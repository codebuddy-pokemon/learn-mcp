import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { BASE, Browser, call, claimsOf, connect, mcpWith, reconnect, startAuthorize, tool } from "../oauth";

// A company's life with real accounts, from the sign-in to the last call:
// invite, join, demote, remove, and one person in two companies. Everything
// here goes through the front door (/mcp) with real tokens.

type Person = Awaited<ReturnType<typeof connect>>;
const PASSWORD = "a-long-test-password";
const verify = (email: string) => env.AUTH_DB.prepare('UPDATE "user" SET "emailVerified" = 1 WHERE "email" = ?').bind(email).run();
const setRole = (orgId: string, userId: string, role: string) =>
  env.AUTH_DB.prepare("UPDATE member SET role = ? WHERE userId = ? AND organizationId = ?").bind(role, userId, orgId).run();
const userId = (person: Person) => String(claimsOf(person.access_token).sub);
const refresh = (person: Person) =>
  call("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: person.refresh_token!, client_id: person.clientId, resource: `${BASE}/mcp` }),
  });

// Put a company on the enterprise tier, as scripts/dedicate.ts does.
async function dedicate(orgId: string) {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  client.on("error", () => {});
  await client.connect();
  await client.query("BEGIN");
  await client.query("SET LOCAL ROLE postgres");
  // The database holds one enterprise company, so the test's one replaces it.
  await client.query("UPDATE tenants SET org_id = $1 WHERE tier = 'enterprise'", [orgId]);
  await client.query("COMMIT");
  await client.end();
}

// Give Hyper Mart its line back, for the other test files.
afterAll(() => dedicate("oHyperMart"));

// The admin invites, the invited person opens the link in their browser and joins.
async function invite(admin: Person, email: string, role = "member"): Promise<string> {
  const { structuredContent } = await tool(admin.access_token, "invite_member", { email, role });
  expect(structuredContent).toMatchObject({ email, role });
  return new URL(structuredContent.link).searchParams.get("id")!;
}
const accept = (browser: Browser, invitationId: string) => browser.json("/api/auth/organization/accept-invitation", { invitationId });

describe.each([["shared tier", false], ["dedicated tier", true]])("a member's life, %s", (label, dedicated) => {
  const tag = dedicated ? "d" : "s";

  it("invites, joins, is demoted, is removed: each change counts on the very next call", async () => {
    const admin = await connect(`admin-${tag}@life.test`);
    if (dedicated) await dedicate(admin.orgId);
    const staff = await connect(`staff-${tag}@life.test`);
    const id = await invite(admin, `staff-${tag}@life.test`);
    await verify(`staff-${tag}@life.test`);
    const page = await (await staff.browser.go(`/invitation?id=${id}`)).text();
    expect(page).toContain(`Join admin-${tag}&#39;s company?`);
    expect((await accept(staff.browser, id)).status).toBe(200);

    // They choose the company when they connect again.
    const token = await reconnect(staff.browser, admin.orgId);
    expect(claimsOf(token).org_id).toBe(admin.orgId);
    expect((await tool(token, "get_company_settings")).isError).toBeFalsy();

    // A member can't do an admin's work. Promoted, the SAME token can. Demoted, it can't again.
    const change = { salesThreshold: 999 };
    expect((await tool(token, "update_company_settings", change)).content[0].text).toContain("403");
    await setRole(admin.orgId, userId(staff), "admin");
    expect((await tool(token, "update_company_settings", change)).isError).toBeFalsy();
    await setRole(admin.orgId, userId(staff), "member");
    for (const [name, args] of [["update_company_settings", change], ["invite_member", { email: "friend@life.test" }], ["remove_member", { email: `admin-${tag}@life.test` }], ["list_company_members", {}]] as const) {
      expect((await tool(token, name, args)).content[0].text, name).toContain("403");
    }

    // Removed by the admin's tool: the same token gets 403 at the door, for every tool.
    const removed = await tool(admin.access_token, "remove_member", { email: `STAFF-${tag}@life.test` });
    expect(removed.structuredContent).toEqual({ email: `staff-${tag}@life.test`, alsoRemoveFromCompanySignIn: false });
    for (const name of ["list_orders", "get_company_settings", "list_my_companies"]) {
      expect((await mcpWith(token, "tools/call", { name, arguments: {} })).status, name).toBe(403);
    }
    // Their own company still works, with the token they had for it.
    expect((await tool(staff.access_token, "list_my_companies")).structuredContent.companies).toEqual([
      { name: `staff-${tag}'s company`, role: "admin", current: true },
    ]);
    // The old invitation doesn't open the door again.
    expect((await accept(staff.browser, id)).status).toBe(400);
  });
});

describe("removing someone", () => {
  it("throws away their refresh token and consent for this company, so the app can't renew", async () => {
    const boss = await connect("boss@renew.test");
    const second = await connect("second@renew.test");
    const id = await invite(boss, "second@renew.test", "admin");
    await verify("second@renew.test");
    await accept(second.browser, id);
    // Two admins now, so the second can remove the first, whose app holds a refresh token.
    const token = await reconnect(second.browser, boss.orgId);
    expect((await tool(token, "remove_member", { email: "boss@renew.test" })).isError).toBeFalsy();
    expect((await refresh(boss)).ok).toBe(false);
    for (const table of ["oauthRefreshToken", "oauthConsent"]) {
      const left = await env.AUTH_DB.prepare(`SELECT count(*) AS n FROM "${table}" WHERE "userId" = ? AND "referenceId" = ?`).bind(userId(boss), boss.orgId).first("n");
      expect(left, table).toBe(0);
    }
  });

  it("refuses to remove the only admin, or someone who isn't in this company, and says the same whether they exist elsewhere", async () => {
    const admin = await connect("only@alone.test");
    const outsider = await connect("outsider@alone.test");
    expect((await tool(admin.access_token, "remove_member", { email: "only@alone.test" })).content[0].text).toContain("only admin");
    const real = (await tool(admin.access_token, "remove_member", { email: "outsider@alone.test" })).content[0].text;
    const nobody = (await tool(admin.access_token, "remove_member", { email: "ghost@alone.test" })).content[0].text;
    expect(real.replace("outsider", "#")).toBe(nobody.replace("ghost", "#"));
    // The outsider still has their own company.
    expect((await tool(outsider.access_token, "list_my_companies")).structuredContent.companies).toHaveLength(1);
  });
});

describe("invitations", () => {
  it("open only for a signed-in person whose verified email is the invited one", async () => {
    const admin = await connect("host@door.test");
    const guest = await connect("guest@door.test");
    const thief = await connect("thief@door.test");
    await verify("thief@door.test");
    const id = await invite(admin, "guest@door.test");

    // Nobody signed in, the wrong person, and the right address but not verified.
    expect((await accept(new Browser(), id)).status).toBe(401);
    expect((await accept(thief.browser, id)).status).toBe(403);
    expect(await (await thief.browser.go(`/invitation?id=${id}`)).text()).not.toContain("host");
    expect((await accept(guest.browser, id)).status).toBe(403);
    expect(await (await guest.browser.go(`/invitation?id=${id}`)).text()).toContain("isn't verified yet");
    expect((await tool(admin.access_token, "list_company_members")).structuredContent.members).toHaveLength(1);

    // A new invitation ends the old one.
    await verify("guest@door.test");
    // The session remembers the person as they were for a moment, so sign in again.
    await guest.browser.json("/api/auth/sign-in/email", { email: "guest@door.test", password: PASSWORD });
    const newer = await invite(admin, "guest@door.test");
    expect((await accept(guest.browser, id)).status).toBe(400);
    expect((await accept(guest.browser, newer)).status).toBe(200);
    expect((await tool(admin.access_token, "invite_member", { email: "guest@door.test" })).content[0].text).toContain("already in your company");
  });

  // Found live: the page sent its address (?id=...) as a signed app request,
  // and Better Auth refused the sign-in with "Something went wrong".
  it("have a page that never passes the invitation's address off as an app's signed request", async () => {
    const guest = new Browser();
    const details = { name: "Page", email: "page@door.test", password: PASSWORD };
    expect((await guest.json("/api/auth/sign-up/email", { ...details, oauth_query: "id=abc" })).status).toBe(400);
    expect((await guest.json("/api/auth/sign-up/email", details)).status).toBe(200);
    const page = await (await guest.go("/invitation?id=abc")).text();
    expect(page).toContain('new URLSearchParams(location.search).has("sig")');
  });

  it("stop working when the admin who sent them is no longer an admin", async () => {
    const admin = await connect("sender@stale.test");
    const guest = await connect("guest@stale.test");
    await verify("guest@stale.test");
    const id = await invite(admin, "guest@stale.test", "admin");
    await setRole(admin.orgId, userId(admin), "member");
    expect((await accept(guest.browser, id)).status).toBe(403);
  });
});

describe("one person in two companies", () => {
  it("gets one company per connection, picks each in turn, and never sees both", async () => {
    // Rana has her own (shared) company and joins an enterprise one.
    const rana = await connect("rana@two.test");
    const other = await connect("owner@two.test");
    await dedicate(other.orgId);
    await verify("rana@two.test");
    await accept(rana.browser, await invite(other, "rana@two.test"));

    const tokens = { own: await reconnect(rana.browser, rana.orgId), other: await reconnect(rana.browser, other.orgId), ownAgain: await reconnect(rana.browser, rana.orgId) };
    expect([tokens.own, tokens.other, tokens.ownAgain].map((t) => claimsOf(t).org_id)).toEqual([rana.orgId, other.orgId, rana.orgId]);

    // Different settings show which company, and which database, each token reaches.
    await tool(tokens.own, "update_company_settings", { salesThreshold: 111 });
    await tool(other.access_token, "update_company_settings", { salesThreshold: 222 });
    const threshold = async (token: string) => (await tool(token, "get_company_settings")).structuredContent.salesThreshold;
    expect([await threshold(tokens.own), await threshold(tokens.other), await threshold(tokens.ownAgain)]).toEqual([111, 222, 111]);

    // The role is per company too: admin at home, member there.
    expect((await tool(tokens.other, "update_company_settings", { salesThreshold: 1 })).isError).toBe(true);

    const { companies } = (await tool(tokens.other, "list_my_companies")).structuredContent;
    expect(companies).toEqual(expect.arrayContaining([
      { name: "rana's company", role: "admin", current: false },
      { name: "owner's company", role: "member", current: true },
    ]));
    expect(JSON.stringify(companies)).not.toContain(rana.orgId); // no IDs
  });

  it("can't get a token for a company the person doesn't belong to, even with a crafted request", async () => {
    const intruder = await connect("intruder@pick.test");
    const victim = await connect("victim@pick.test");
    const { response: toConsent } = await startAuthorize(intruder.browser);
    const oauthQuery = new URL(toConsent.headers.get("location")!, BASE).search.slice(1);
    expect((await intruder.browser.json("/api/auth/organization/set-active", { organizationId: victim.orgId, oauth_query: oauthQuery })).status).toBe(403);
    // Pushing on with the consent anyway: no company was chosen, so no code comes back.
    const consent = await intruder.browser.json("/api/auth/oauth2/consent", { accept: true, oauth_query: oauthQuery });
    expect(await consent.text()).not.toContain("code=");
    // Naming the company in a header changes nothing either.
    const response = await call("/mcp", { method: "POST", headers: { authorization: "Bearer x", "x-tenant": victim.orgId } });
    expect(response.status).toBe(401);
  });
});
