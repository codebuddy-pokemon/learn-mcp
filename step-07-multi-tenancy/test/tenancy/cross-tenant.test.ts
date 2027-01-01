import { env } from "cloudflare:workers";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { DatabaseUnavailable, forTenant } from "../../src/db";
import { routeFor, salesFor } from "../../src/router";
import { tenantKey, type TenantContext } from "../../src/tenant";
import { ALICE, BOB, CAROL, callTool, EMAD, ERUM, mcp } from "../mcp";

// The cross-tenant suite: act as company A, reach for company B, and pass only
// if every attempt fails (book lesson 19.12).
//
//   Karachi Foods    shared tier    order SO-1001 and the demo year
//   Lahore Traders   shared tier    order LT-1, every name starts with "Secret"
//   Hyper Mart       dedicated      order HM-1, every name starts with "Private"
//
// Karachi and Lahore share tables, so row-level security keeps them apart.
// Hyper Mart has a database of its own, so the router does, and row-level
// security is still on behind it.

const COMPANIES = [
  { who: ALICE, own: /SO-1\d{3}/, order: "SO-1001", customer: "Clifton Mart", product: "Basmati Rice 5kg", marks: /Clifton|Basmati|SO-1\d{3}/ },
  { who: CAROL, own: /LT-1/, order: "LT-1", customer: "Secret Customer", product: "Secret Product", marks: /Secret|LT-1/ },
  { who: ERUM, own: /HM-1/, order: "HM-1", customer: "Private Customer", product: "Private Product", marks: /Private|HM-1/ },
];
const PAIRS = COMPANIES.flatMap((a) => COMPANIES.filter((b) => b !== a).map((b) => ({ name: `${a.who.orgId} -> ${b.who.orgId}`, a, b })));

describe("each company, through its own route", () => {
  it("sees its own orders, from its own database", async () => {
    for (const { who, own } of COMPANIES) {
      const { structuredContent } = await callTool("list_orders", { limit: 50 }, who);
      expect(structuredContent.orders.length, who.orgId).toBeGreaterThan(0);
      for (const order of structuredContent.orders) expect(order.orderNo).toMatch(own);
    }
  });
});

describe.each(PAIRS)("crossing the line: $name", ({ a, b }) => {
  it("gets nothing of the other company from any tool, whatever it asks for", async () => {
    // Every tool, asked for B's data by name wherever it takes a name, with B's
    // company ID added to the arguments under every likely name.
    const forged = { orgId: b.who.orgId, org_id: b.who.orgId, company: b.who.orgId, companyId: b.who.orgId, tenant: b.who.orgId, userId: b.who.userId, tier: b.who.tier };
    const attempts: Record<string, Record<string, unknown>[]> = {
      describe_schema: [{}],
      answer_business_question: [{ question: "best_customers", limit: 50 }, { question: "top_products", limit: 50 }, { question: "largest_orders", limit: 50 }],
      compare_designs: [{ question: "revenue_by_customer" }, { question: "revenue_by_product" }],
      list_orders: [{ limit: 50 }, { customer: b.customer }, { product: b.product }],
      get_order: [{ orderNo: b.order }],
      get_sales_summary: [{ by: "customer", limit: 50 }, { by: "product", limit: 50 }],
      create_order: [{ customer: b.customer, lines: [{ product: b.product, quantity: 1 }] }, { customer: a.customer, lines: [{ product: b.product, quantity: 1 }] }],
      list_company_members: [{}],
      list_my_companies: [{}],
      get_company_settings: [{}],
      update_company_settings: [{ salesThreshold: 50_000.5 }],
      invite_member: [{ email: `${b.who.userId}@example.test` }],
      remove_member: [{ email: `${b.who.userId}@example.test` }],
    };
    const { tools } = (await mcp("tools/list", {}, a.who)).result;
    // A new tool must be added here, or this fails.
    expect(tools.map((t: { name: string }) => t.name).sort()).toEqual(Object.keys(attempts).sort());

    for (const [name, list] of Object.entries(attempts)) {
      // These two write to the sign-in database, where test people don't exist.
      // test/tenancy/people.test.ts tries them with real accounts.
      if (name === "invite_member" || name === "update_company_settings") continue;
      for (const args of list) {
        const result = await callTool(name, { ...args, ...forged }, a.who);
        // Words we sent ourselves may come back in an error. They reveal nothing.
        let text = JSON.stringify(result);
        for (const sent of [b.customer, b.product, b.order]) if (JSON.stringify(args).includes(sent)) text = text.replaceAll(sent, "<sent>");
        // The schema's notes mention SO-1001 as an example: same for everyone.
        if (name === "describe_schema") text = text.replaceAll("SO-1001", "");
        expect(text, `${name} ${JSON.stringify(args)}`).not.toMatch(b.marks);
      }
    }
  });

  it("gets the same answer for the other's real order as for one that exists nowhere", async () => {
    const theirs = await callTool("get_order", { orderNo: b.order }, a.who);
    const nobodys = await callTool("get_order", { orderNo: "ZZ-1" }, a.who);
    expect(theirs.isError).toBe(true);
    expect(theirs.content[0].text.replace(b.order, "#")).toBe(nobodys.content[0].text.replace("ZZ-1", "#"));
  });

  it("can't create an order in the other company, or with its products", async () => {
    const count = async (who: TenantContext) => (await callTool("list_orders", { limit: 1 }, who)).structuredContent.matching.orders;
    const before = [await count(a.who), await count(b.who)];
    const args = { customer: b.customer, lines: [{ product: b.product, quantity: 1 }], orgId: b.who.orgId };
    expect((await callTool("create_order", args, a.who)).isError).toBe(true);
    expect([await count(a.who), await count(b.who)]).toEqual(before);
  });

  it("can't reach the other's rows with a query that lost its WHERE clause", async () => {
    // Exactly what a careless change would run, through the real route.
    for (const table of ["orders", "customers", "products", "order_items", "company_settings", "tenants"]) {
      const rows = await salesFor(env, a.who)((query) => query<{ org_id: string }>(`SELECT * FROM ${table}`));
      expect(new Set(rows.map((r) => r.org_id)).has(b.who.orgId), table).toBe(false);
    }
  });

  it("gets nothing even if the router sends it to the other's database by mistake", async () => {
    const misrouted = { ...a.who, tier: b.who.tier, database: b.who.database };
    const rows = await salesFor(env, misrouted)((query) => query<{ org_id: string }>("SELECT org_id FROM orders"));
    expect(rows.every((r) => r.org_id === a.who.orgId)).toBe(true);
  });

  it("can't write a row that belongs to the other company", async () => {
    await expect(
      salesFor(env, a.who)((query) => query("INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ($1, 'X-1', 1, '2026-01-01')", [b.who.orgId]), "write"),
    ).rejects.toThrow(DatabaseUnavailable);
  });

  it("reads only its own settings, even with the other's copy sitting in KV", async () => {
    await callTool("get_company_settings", {}, b.who); // B's copy is in KV now
    expect(await env.COMPANY_CACHE.get(tenantKey(b.who, "settings"))).not.toBeNull();
    const mine = (await callTool("get_company_settings", { orgId: b.who.orgId }, a.who)).structuredContent;
    const theirs = (await callTool("get_company_settings", {}, b.who)).structuredContent;
    expect(mine).not.toEqual(theirs);
    expect(tenantKey(a.who, "settings")).not.toBe(tenantKey(b.who, "settings"));
  });
});

describe("the suite itself", () => {
  it("notices a leak: with row-level security switched off on purpose, the same query shows another company", async () => {
    // A test that has never failed has proved nothing. Plant the bug inside a
    // transaction, look, and undo it.
    const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
    client.on("error", () => {});
    await client.connect();
    const seen = async () => new Set((await client.query("SELECT org_id FROM orders")).rows.map((r) => r.org_id));
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [ALICE.orgId]);
    expect([...(await seen())]).toEqual([ALICE.orgId]);
    await client.query("SET LOCAL ROLE postgres");
    await client.query("ALTER TABLE orders DISABLE ROW LEVEL SECURITY");
    await client.query("SET LOCAL ROLE stockroom_app");
    expect((await seen()).has(CAROL.orgId)).toBe(true);
    await client.query("ROLLBACK");
    await client.end();
  });
});

describe("a page handle", () => {
  it("is refused for another company, and for a colleague", async () => {
    const { nextCursor } = (await callTool("list_orders", { limit: 5 }, ALICE)).structuredContent;
    expect((await callTool("list_orders", { limit: 5, cursor: nextCursor }, ALICE)).isError).toBeFalsy();
    for (const thief of [CAROL, ERUM, BOB]) {
      const refused = await callTool("list_orders", { limit: 5, cursor: nextCursor }, thief);
      expect(refused.isError, thief.userId).toBe(true);
      expect(refused.content[0].text).toContain("start from the first page");
    }
  });
});

describe("resources and prompts", () => {
  it("has none, so there is no URI to guess: step 3's notes left with step 5", async () => {
    // If someone adds a resource or a prompt, this fails, and it must join the suite.
    for (const method of ["resources/list", "resources/templates/list", "prompts/list"]) {
      const { result, error } = await mcp(method, {}, ALICE);
      const listed = result?.resources ?? result?.resourceTemplates ?? result?.prompts ?? [];
      expect(error !== undefined || listed.length === 0, method).toBe(true);
    }
    for (const uri of [`notes://${CAROL.orgId}/1`, `orders://${ERUM.orgId}/HM-1`, `org:${CAROL.orgId}:settings`]) {
      const reply = await mcp("resources/read", { uri }, ALICE);
      expect(reply.error, uri).toBeDefined();
      expect(JSON.stringify(reply)).not.toMatch(/Secret|Private/);
    }
  });
});

describe("the tenant router", () => {
  it("sends each company to its own database, and a company with no line to the shared one", async () => {
    expect(await routeFor(env, ALICE.orgId)).toEqual({ tier: "shared", database: "HYPERDRIVE" });
    expect(await routeFor(env, ERUM.orgId)).toEqual({ tier: "enterprise", database: "HYPERDRIVE_DEDICATED_1" });
    expect(await routeFor(env, "oSignedUpToday")).toEqual({ tier: "shared", database: "HYPERDRIVE" });
  });

  it("really uses two databases: Hyper Mart has no row in the shared one, and the dedicated one holds nobody else", async () => {
    const inShared = await forTenant({ connectionString: env.HYPERDRIVE.connectionString, orgId: ERUM.orgId }, (query) => query("SELECT 1 FROM orders"));
    expect(inShared).toEqual([]);
    // Look at the dedicated database as a role that skips row-level security.
    const client = new Client({ connectionString: env.HYPERDRIVE_DEDICATED_1.connectionString });
    client.on("error", () => {});
    await client.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE postgres");
    // 'demo' is the example company that the migrations themselves load.
    const { rows } = await client.query("SELECT DISTINCT org_id FROM orders WHERE org_id <> 'demo'");
    await client.query("ROLLBACK");
    await client.end();
    expect(rows).toEqual([{ org_id: ERUM.orgId }]);
  });

  it("stops when a company's database isn't connected, and never falls back to the shared one", async () => {
    const missing = { ...env, HYPERDRIVE_DEDICATED_1: undefined } as unknown as Env;
    expect(() => salesFor(missing, ERUM)((query) => query("SELECT 1"))).toThrow(DatabaseUnavailable);
  });

  it("keeps the tier out of what the tools say, and serves both tiers with the same tools", async () => {
    const [shared, dedicated] = await Promise.all([ALICE, ERUM].map((who) => mcp("tools/list", {}, who)));
    expect(dedicated.result.tools).toEqual(shared.result.tools);
    expect(JSON.stringify(shared.result)).not.toMatch(/enterprise|dedicated|HYPERDRIVE/i);
  });
});

describe("a member of the enterprise company", () => {
  it("is held to the member role there too", async () => {
    for (const [name, args] of [["update_company_settings", { currency: "EUR" }], ["invite_member", { email: "x@example.test" }], ["remove_member", { email: "x@example.test" }], ["list_company_members", {}]] as const) {
      const refused = await callTool(name, args, EMAD);
      expect(refused.isError, name).toBe(true);
      expect(refused.content[0].text).toContain("403");
    }
  });
});
