import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ssoProviderId } from "../src/pages";
import { BASE, base64url, Browser, call, claimsOf, connect, finishConsent, startAuthorize, tool } from "./oauth";

// Company sign-in (SSO), end to end, with a pretend Okta. Karachi Foods'
// admin links the company's identity provider; then Ali, who works there,
// connects an AI app by signing in with his company account. The pretend
// Okta answers our server's calls to it (discovery, keys, token), so the
// test needs no internet and no real Okta account.

const ISSUER = "https://stockroom-test.okta.com";
const CLIENT_ID = "okta-client-id";
const CLIENT_SECRET = "okta-test-secret";
const DOMAIN = "karachifoods.test";

// The pretend Okta's signing key, and who it will say signed in next.
let keys: CryptoKeyPair;
let jwk: JsonWebKey;
let nextPerson: { sub: string; email: string; name: string };

async function signIdToken(claims: Record<string, unknown>) {
  const enc = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));
  const input = `${enc({ alg: "RS256", kid: "test-key", typ: "JWT" })}.${enc(claims)}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(input));
  return `${input}.${base64url(signature)}`;
}

// The pretend Okta. Any other address goes to the real fetch.
const realFetch = globalThis.fetch;
async function pretendOkta(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.origin !== ISSUER) return realFetch(input, init);
  if (url.pathname === "/.well-known/openid-configuration") {
    return Response.json({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/oauth2/v1/authorize`,
      token_endpoint: `${ISSUER}/oauth2/v1/token`,
      jwks_uri: `${ISSUER}/oauth2/v1/keys`,
      response_types_supported: ["code"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
    });
  }
  if (url.pathname === "/oauth2/v1/keys") return Response.json({ keys: [{ ...jwk, kid: "test-key", use: "sig", alg: "RS256" }] });
  if (url.pathname === "/oauth2/v1/token") {
    const now = Math.floor(Date.now() / 1000);
    const idToken = await signIdToken({ iss: ISSUER, aud: CLIENT_ID, iat: now, exp: now + 300, ...nextPerson });
    return Response.json({ access_token: "okta-access-token", token_type: "Bearer", expires_in: 300, id_token: idToken });
  }
  return new Response("not found", { status: 404 });
}

beforeEach(async () => {
  // Each test links the same email domain, so forget the link of the test before.
  await env.AUTH_DB.prepare('DELETE FROM "ssoProvider"').run();
  keys = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  jwk = (await crypto.subtle.exportKey("jwk", keys.publicKey)) as JsonWebKey;
  vi.spyOn(globalThis, "fetch").mockImplementation(pretendOkta);
});
afterEach(() => vi.restoreAllMocks());

// Karachi Foods' admin links the company to the pretend Okta.
async function linkCompany(adminEmail: string) {
  const admin = await connect(adminEmail);
  const settings = await admin.browser.go("/company/sso");
  expect(settings.status).toBe(200);
  expect(await settings.text()).toContain(`${BASE}/api/auth/sso/callback/${ssoProviderId(admin.orgId)}`);
  const linked = await admin.browser.json("/api/auth/sso/register", {
    providerId: ssoProviderId(admin.orgId),
    organizationId: admin.orgId,
    issuer: ISSUER,
    domain: DOMAIN,
    oidcConfig: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, pkce: true, scopes: ["openid", "email", "profile"] },
  });
  expect(linked.status).toBe(200);
  return admin;
}

// Someone clicks "Sign in with your company" while connecting an AI app,
// and the pretend Okta sends them back as `person`.
async function signInWithCompany(person: { sub: string; email: string; name: string }) {
  const browser = new Browser();
  const started = await startAuthorize(browser);
  const signInUrl = new URL(started.response.headers.get("location")!, BASE);
  expect(signInUrl.pathname).toBe("/sign-in");

  // What the sign-in page sends: come back to the app's original request.
  const resume = new URLSearchParams(signInUrl.search);
  for (const name of ["sig", "exp", "ba_iat", "ba_pl"]) resume.delete(name);
  const sso = await browser.json("/api/auth/sign-in/sso", {
    email: person.email,
    callbackURL: `/api/auth/oauth2/authorize?${resume}`,
    errorCallbackURL: "/sso-problem",
    oauth_query: signInUrl.search.slice(1),
  });
  expect(sso.status).toBe(200);
  const toOkta = new URL(((await sso.json()) as { url: string }).url);
  expect(toOkta.origin + toOkta.pathname).toBe(`${ISSUER}/oauth2/v1/authorize`);
  expect(toOkta.searchParams.get("code_challenge_method")).toBe("S256");

  // Okta checks who they are, then sends the browser back with a code.
  nextPerson = person;
  const back = await browser.go(
    `${new URL(toOkta.searchParams.get("redirect_uri")!).pathname}?code=okta-code&state=${toOkta.searchParams.get("state")}`,
  );
  return { browser, started, back };
}

describe("company sign-in (SSO)", () => {
  it("signs a company's staff member in through their identity provider, as a member of that company only", async () => {
    const admin = await linkCompany(`owner@${DOMAIN}`);
    const ali = { sub: "okta-user-ali", email: `ali@${DOMAIN}`, name: "Ali" };
    const { browser, started, back } = await signInWithCompany(ali);

    // Back from Okta, signed in: the browser returns to the app's request,
    // which now moves on to the consent page.
    expect(back.status).toBe(302);
    const resumed = new URL(back.headers.get("location")!, BASE);
    expect(resumed.pathname).toBe("/api/auth/oauth2/authorize");
    const toConsent = await browser.go(resumed.pathname + resumed.search);
    expect(toConsent.status).toBe(302);
    const consentUrl = new URL(toConsent.headers.get("location")!, BASE);
    const connected = await finishConsent(browser, consentUrl, started);

    // Ali belongs to Karachi Foods only (no personal company), as a member.
    expect(connected.companies.map((c) => c.id)).toEqual([admin.orgId]);
    expect(claimsOf(connected.access_token).org_id).toBe(admin.orgId);
    // The token is our own, made for our /mcp, not Okta's.
    expect(claimsOf(connected.access_token).iss).toBe(`${BASE}/api/auth`);

    // Our rules still decide what he may do: members can't list members...
    const refused = await tool(connected.access_token, "list_company_members");
    expect(refused.isError).toBe(true);
    // ...and the admin sees him as a member.
    const members = await tool(admin.access_token, "list_company_members");
    expect(members.structuredContent.members).toContainEqual({ name: "Ali", email: ali.email, role: "member" });
  });

  it("warns the admin who removes a staff member that company sign-in would add them again", async () => {
    const admin = await linkCompany(`hr@${DOMAIN}`);
    const zara = { sub: "okta-user-zara", email: `zara@${DOMAIN}`, name: "Zara" };
    await signInWithCompany(zara);
    const removed = await tool(admin.access_token, "remove_member", { email: zara.email });
    expect(removed.structuredContent).toEqual({ email: zara.email, alsoRemoveFromCompanySignIn: true });
    // This is why: the identity provider still says Zara works there.
    await signInWithCompany(zara);
    const { members } = (await tool(admin.access_token, "list_company_members")).structuredContent;
    expect(members.map((m: { email: string }) => m.email)).toContain(zara.email);
  });

  it("never signs someone into an existing account just because the identity provider says the email matches", async () => {
    await linkCompany(`owner2@${DOMAIN}`);
    // An account that signed up with a password.
    const existing = await connect(`sara@${DOMAIN}`);
    // The identity provider claims to be Sara.
    const { back } = await signInWithCompany({ sub: "okta-user-not-sara", email: `sara@${DOMAIN}`, name: "Not Sara" });
    expect(back.status).toBe(302);
    const location = new URL(back.headers.get("location")!, BASE);
    expect(location.pathname).toBe("/sso-problem");
    expect(location.searchParams.get("error")).toBe("account not linked");
    // And no new membership appeared in Sara's company.
    const members = await tool(existing.access_token, "list_company_members");
    expect(members.structuredContent.members).toHaveLength(1);
  });

  it("lets only a company's admin link an identity provider", async () => {
    const admin = await connect("owner3@lahoretraders.test");
    const outsider = await connect("someone@elsewhere.test");
    const attempt = await outsider.browser.json("/api/auth/sso/register", {
      providerId: ssoProviderId(admin.orgId),
      organizationId: admin.orgId,
      issuer: ISSUER,
      domain: "lahoretraders.test",
      oidcConfig: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, pkce: true },
    });
    expect(attempt.status).toBe(400);
    expect(await attempt.text()).toContain("not a member");

    // A plain member of the company is refused too.
    const memberId = claimsOf(outsider.access_token).sub as string;
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
      .bind(crypto.randomUUID(), admin.orgId, memberId, Date.now())
      .run();
    const again = await outsider.browser.json("/api/auth/sso/register", {
      providerId: ssoProviderId(admin.orgId),
      organizationId: admin.orgId,
      issuer: ISSUER,
      domain: "lahoretraders.test",
      oidcConfig: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, pkce: true },
    });
    expect(again.status).toBe(403);
  });

  it("tells someone whose company hasn't set up SSO to use their password", async () => {
    const page = await call("/sign-in");
    expect(await page.text()).toContain("Sign in with your company");
    const response = await new Browser().json("/api/auth/sign-in/sso", { email: "ali@no-sso-here.test", callbackURL: "/" });
    expect(response.status).toBe(404);
  });
});
