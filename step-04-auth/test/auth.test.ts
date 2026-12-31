import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { request as mcpRequest } from "./mcp";
import { BASE, base64url, Browser, call, claimsOf, connect, incoming, mcpWith, REDIRECT, registerClient, tool } from "./oauth";

// The whole sign-in, end to end, the way Claude or ChatGPT runs it (book
// lesson 18.2): a 401, discovery, sign-up, registration, PKCE, consent with a
// company, the code swapped for a token, then /mcp with that token.

describe("the lock on /mcp", () => {
  it("answers 401 without a token, pointing to where to sign in", async () => {
    const response = await worker.fetch(incoming(mcpRequest("tools/list")), env);
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain("Bearer");
    expect(challenge).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("answers 401 for a made-up token", async () => {
    const response = await mcpWith("not.a.real-token", "tools/list");
    expect(response.status).toBe(401);
  });

  it("publishes both discovery documents", async () => {
    const resource = (await (await call("/.well-known/oauth-protected-resource/mcp")).json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(resource.resource).toBe(`${BASE}/mcp`);
    expect(resource.authorization_servers).toEqual([`${BASE}/api/auth`]);

    const server = (await (await call("/.well-known/oauth-authorization-server/api/auth")).json()) as Record<string, unknown>;
    expect(server.issuer).toBe(`${BASE}/api/auth`);
    expect(server.client_id_metadata_document_supported).toBe(true);
    expect(server.code_challenge_methods_supported).toEqual(["S256"]);
  });
});

describe("signing in from an AI app", () => {
  it("gives a first-time user a personal company in which they are admin", async () => {
    const amna = await connect("amna@karachifoods.test");
    const claims = claimsOf(amna.access_token);
    // Made for our /mcp address (and Better Auth's own userinfo endpoint,
    // because the app asked for openid).
    expect([claims.aud].flat()).toContain(`${BASE}/mcp`);
    expect(claims.org_id).toBe(amna.orgId);
    expect(String(claims.scope).split(" ")).toContain("notes");

    const members = await tool(amna.access_token, "list_company_members");
    expect(members.isError).toBeFalsy();
    expect(members.structuredContent.members).toEqual([
      { name: "amna", email: "amna@karachifoods.test", role: "admin" },
    ]);
  });

  it("keeps each signed-in user's notes apart, end to end", async () => {
    const amna = await connect("amna2@karachifoods.test");
    const bilal = await connect("bilal@lahoretraders.test");

    const created = await tool(amna.access_token, "create_note", { account: "Karachi Foods", kind: "call", text: "Amna's note" });
    const id = created.structuredContent.note.id;

    const bilalsList = await tool(bilal.access_token, "list_notes", { limit: 50 });
    expect(bilalsList.structuredContent.notes).toEqual([]);
    const bilalsRead = await tool(bilal.access_token, "get_note", { id });
    expect(bilalsRead.isError).toBe(true);

    // And the note really is stored under Amna's company and user.
    const keys = await env.NOTES.list({ prefix: `org:${amna.orgId}:user:${claimsOf(amna.access_token).sub}:note:` });
    expect(keys.keys.map((k) => k.name.split(":").pop())).toContain(id);
  });

  it("checks the role on every request: a member who is added sees a 403-style error from the admin tool", async () => {
    const owner = await connect("owner@karachifoods.test");
    const staff = await connect("staff@karachifoods.test");
    // The owner adds the staff member to their company as a plain member,
    // the way an admin would. (Inserted directly, as invitations need email.)
    const staffId = String(claimsOf(staff.access_token).sub);
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
      .bind(crypto.randomUUID(), owner.orgId, staffId, new Date().toISOString())
      .run();

    // The staff member connects again and chooses the owner's company.
    const signIn = new Browser();
    await signIn.json("/api/auth/sign-in/email", { email: "staff@karachifoods.test", password: "a-long-test-password" });
    const asMember = await reconnect(signIn, owner.orgId);
    expect(claimsOf(asMember).org_id).toBe(owner.orgId);

    const refused = await tool(asMember, "list_company_members");
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain("403");

    // Promote them: the very next call with the SAME token is allowed.
    await env.AUTH_DB.prepare("UPDATE member SET role = 'admin' WHERE userId = ? AND organizationId = ?").bind(staffId, owner.orgId).run();
    const allowed = await tool(asMember, "list_company_members");
    expect(allowed.isError).toBeFalsy();

    // Remove them: the same token now gets 403 at the door, before any tool runs.
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(staffId, owner.orgId).run();
    const removed = await mcpWith(asMember, "tools/call", { name: "list_notes", arguments: {} });
    expect(removed.status).toBe(403);
  });

  it("refuses to let a user pick a company they don't belong to", async () => {
    const intruder = await connect("intruder@example.test");
    const victim = await connect("victim@example.test");
    const result = await intruder.browser.json("/api/auth/organization/set-active", { organizationId: victim.orgId });
    expect(result.status).toBe(403);
  });
});

// Run the sign-in again for someone who already has a session, choosing a
// company, and return the new access token.
async function reconnect(browser: Browser, orgId: string): Promise<string> {
  const clientId = await registerClient();
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const authorize = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope: "openid notes",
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

describe("password guessing", () => {
  it("allows 5 sign-in tries a minute from one address, then answers 429", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const response = await call("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7" },
        body: JSON.stringify({ email: "nobody@example.test", password: `wrong-password-${i}` }),
      });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(5)).toEqual([429, 429]);
  });
});

describe("token checks and CORS", () => {
  it("refuses a token whose signature was changed", async () => {
    const amna = await connect("amna-tamper@karachifoods.test");
    const [head, body, signature] = amna.access_token.split(".");
    const flipped = (signature[0] === "A" ? "B" : "A") + signature.slice(1);
    const response = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${head}.${body}.${flipped}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
  });

  it("refuses a real token that was made for a different server", async () => {
    const amna = await connect("amna-audience@karachifoods.test");
    // Same database and keys, but a server at another address: the token's
    // audience (http://localhost/mcp) is not this server's /mcp, so no entry.
    const other = "http://127.0.0.1:8787";
    const response = await worker.fetch(
      incoming(
        new Request(`${other}/mcp`, {
          method: "POST",
          headers: {
            host: "127.0.0.1:8787",
            authorization: `Bearer ${amna.access_token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        }),
      ),
      // The type only allows our two real addresses, so cast for this one test.
      { ...env, BETTER_AUTH_URL: other as typeof env.BETTER_AUTH_URL },
    );
    expect(response.status).toBe(401);
  });

  it("answers a browser's preflight without a token, and lets it read the 401's sign-in pointer", async () => {
    const preflight = await call("/mcp", {
      method: "OPTIONS",
      headers: { origin: "https://inspector.example", "access-control-request-method": "POST" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-headers")).toContain("Authorization");

    const locked = await call("/mcp", { method: "POST", headers: { origin: "https://inspector.example" } });
    expect(locked.status).toBe(401);
    expect(locked.headers.get("access-control-expose-headers")).toContain("WWW-Authenticate");
  });
});
