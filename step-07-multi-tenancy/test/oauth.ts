import { env } from "cloudflare:workers";
import { expect } from "vitest";
import worker from "../src/index";
import { request as mcpRequest } from "./mcp";

// Helpers that play the AI app and the person's browser through a whole
// sign-in (book lesson 18.2), shared by auth.test.ts and sso.test.ts.

export const BASE = "http://localhost";
export const REDIRECT = "http://127.0.0.1:9999/callback";

let nextCaller = 0;

// A request from outside, as the Worker receives it. (Cloudflare adds the
// cf details to real requests; tests build plain ones.)
export const incoming = (req: Request) => req as Request<unknown, IncomingRequestCfProperties>;

export function call(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("host", "localhost");
  // A fresh caller address unless the test chose one (see the rate limit).
  if (!headers.has("cf-connecting-ip")) headers.set("cf-connecting-ip", `192.0.2.${(nextCaller++ % 250) + 1}`);
  if (init.method && init.method !== "GET") headers.set("origin", BASE);
  return worker.fetch(incoming(new Request(`${BASE}${input}`, { ...init, headers, redirect: "manual" })), env);
}

// A browser's cookie jar, just enough for one person's session.
// Each test person browses from their own address, so the sign-in rate limit
// (5 tries a minute per address) only counts their own tries.
let nextAddress = 1;
export class Browser {
  cookies = new Map<string, string>();
  address = `198.51.100.${nextAddress++}`;
  async go(input: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("cf-connecting-ip", this.address);
    if (this.cookies.size) headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await call(input, { ...init, headers });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const [name, value] = pair.split("=");
      this.cookies.set(name.trim(), value ?? "");
    }
    return response;
  }
  json(input: string, body: unknown) {
    return this.go(input, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }
}

export const base64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function registerClient(): Promise<string> {
  const response = await call("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test app",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { client_id: string }).client_id;
}

// The app's side of the start of a sign-in: register, make a PKCE pair and
// open the authorize address in the person's browser.
export async function startAuthorize(browser: Browser) {
  const clientId = await registerClient();
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const authorize = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope: "openid offline_access sales",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz",
    resource: `${BASE}/mcp`,
  });
  const response = await browser.go(`/api/auth/oauth2/authorize?${authorize}`);
  return { clientId, verifier, response };
}

// The person on the consent page: pick a company, allow, and the app swaps
// the code for a token.
export async function finishConsent(
  browser: Browser,
  consentUrl: URL,
  started: { clientId: string; verifier: string },
  chooseCompany?: (companies: { id: string; name: string }[]) => string,
) {
  expect(consentUrl.pathname).toBe("/consent");
  // The consent page itself renders for the signed-in person.
  const page = await browser.go(consentUrl.pathname + consentUrl.search);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("Which company?");

  const companies = (await (await browser.go("/api/auth/organization/list")).json()) as { id: string; name: string }[];
  const orgId = chooseCompany ? chooseCompany(companies) : companies[0].id;
  const oauthQuery = consentUrl.search.slice(1);
  expect((await browser.json("/api/auth/organization/set-active", { organizationId: orgId, oauth_query: oauthQuery })).status).toBe(200);
  const consent = await browser.json("/api/auth/oauth2/consent", { accept: true, oauth_query: oauthQuery });
  expect(consent.status).toBe(200);
  const back = new URL(((await consent.json()) as { url: string }).url);
  expect(back.origin + back.pathname).toBe(REDIRECT);
  expect(back.searchParams.get("state")).toBe("xyz");

  const token = await call("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: back.searchParams.get("code")!,
      redirect_uri: REDIRECT,
      client_id: started.clientId,
      code_verifier: started.verifier,
      resource: `${BASE}/mcp`,
    }),
  });
  expect(token.status).toBe(200);
  const tokens = (await token.json()) as { access_token: string; refresh_token?: string };
  return { ...tokens, clientId: started.clientId, orgId, browser, companies };
}

// Sign a new person up and connect the app for them, returning their token.
export async function connect(email: string, chooseCompany?: (companies: { id: string; name: string }[]) => string) {
  const browser = new Browser();
  const signUp = await browser.json("/api/auth/sign-up/email", { name: email.split("@")[0], email, password: "a-long-test-password" });
  expect(signUp.status).toBe(200);
  const started = await startAuthorize(browser);
  expect(started.response.status).toBe(302);
  const consentUrl = new URL(started.response.headers.get("location")!, BASE);
  return finishConsent(browser, consentUrl, started, chooseCompany);
}

export function claimsOf(token: string): Record<string, unknown> {
  const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(payload));
}

export async function mcpWith(token: string, method: string, params: Record<string, unknown> = {}) {
  const req = mcpRequest(method, params);
  const headers = new Headers(req.headers);
  headers.set("authorization", `Bearer ${token}`);
  return worker.fetch(incoming(new Request(req, { headers })), env);
}

export async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const response = await mcpWith(token, "tools/call", { name, arguments: args });
  expect(response.status).toBe(200);
  // any: each tool returns a different shape.
  return ((await response.json()) as { result: any }).result;
}

// Run the sign-in again for someone who already has a session, choosing a
// company, and return the new access token.
export async function reconnect(browser: Browser, orgId: string): Promise<string> {
  const clientId = await registerClient();
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const authorize = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope: "openid sales",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${BASE}/mcp`,
  });
  const toConsent = await browser.go(`/api/auth/oauth2/authorize?${authorize}`);
  const oauthQuery = new URL(toConsent.headers.get("location")!, BASE).search.slice(1);
  await browser.json("/api/auth/organization/set-active", { organizationId: orgId, oauth_query: oauthQuery });
  const consent = await browser.json("/api/auth/oauth2/consent", { accept: true, oauth_query: oauthQuery });
  const code = new URL(((await consent.json()) as { url: string }).url).searchParams.get("code")!;
  const token = await call("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, resource: `${BASE}/mcp` }),
  });
  return ((await token.json()) as { access_token: string }).access_token;
}
