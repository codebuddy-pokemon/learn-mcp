import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ALICE, CAROL, callTool, mcp } from "./mcp";

// The data matrix (book lesson 19.12): act as ONE company against every table
// and every tool, through the connector role the Worker uses, and look for
// anything of another company's. Then plant bugs on purpose and check that the
// matrix catches them. A test that has never failed has proved nothing.

const KARACHI = ALICE.orgId; // the demo year: 114 orders
const LAHORE = CAROL.orgId; // one order, every name starts with "Secret"

let client: Client;

// Every table that holds a company's rows, found in the catalog rather than
// listed by hand, so a new table is in the matrix from the day it is added.
async function businessTables(): Promise<string[]> {
  // pg_attribute lists every column, even of tables this role may not read.
  const { rows } = await client.query<{ name: string }>(
    `SELECT format('%I.%I', t.relnamespace::regnamespace, t.relname) AS name
     FROM pg_class t JOIN pg_attribute a ON a.attrelid = t.oid AND a.attname = 'org_id'
     WHERE t.relkind IN ('r', 'p') AND t.relnamespace IN ('public'::regnamespace, 'staging'::regnamespace)
     ORDER BY 1`,
  );
  return rows.map((r) => r.name);
}

// Run one probe, keep the transaction usable if Postgres refuses it, and give
// back the rows, or the error code.
async function probe(sql: string, params: unknown[] = []) {
  await client.query("SAVEPOINT probe");
  try {
    const result = await client.query(sql, params);
    await client.query("RELEASE SAVEPOINT probe");
    return { rows: result.rows, rowCount: result.rowCount ?? 0, code: null as string | null };
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT probe");
    return { rows: [], rowCount: 0, code: (error as { code: string }).code };
  }
}

const PERMISSION_DENIED = "42501"; // also the code for "violates row-level security policy"

// The matrix itself. `setCompany` is how a call picks its company. The real
// way is forTenant's: set_config(..., true) at the start of the transaction.
// It returns every leak it found, as plain sentences. [] means none.
async function dataMatrix(setCompany: (orgId: string) => Promise<void> = (orgId) => client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]).then(() => {})) {
  const leaks: string[] = [];
  for (const table of await businessTables()) {
    await setCompany(KARACHI);

    // Read: nothing of another company, and all of our own.
    const theirs = await probe(`SELECT count(*)::int AS n FROM ${table} WHERE org_id <> $1`, [KARACHI]);
    if (theirs.rows[0]?.n > 0) leaks.push(`${table}: Karachi read ${theirs.rows[0].n} row(s) of another company`);
    const ours = await probe(`SELECT count(*)::int AS n FROM ${table}`);
    if (!(ours.rows[0]?.n > 0)) leaks.push(`${table}: Karachi can't see its own rows`);

    // Change and delete: nothing of another company. A refusal is fine too.
    for (const sql of [`UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, `DELETE FROM ${table} WHERE org_id = $1`]) {
      const result = await probe(sql, [LAHORE]);
      if (result.rowCount > 0) leaks.push(`${table}: Karachi ${sql.split(" ")[0]} reached ${result.rowCount} Lahore row(s)`);
    }

    // Write: a copy of one of our own rows, relabelled as Lahore's, must be
    // refused by the database. Any other outcome (saved, or stopped only later
    // by a key) means the guard let it through.
    const write = await probe(
      `INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table}, to_jsonb(t) || jsonb_build_object('org_id', $1::text))).* FROM ${table} t LIMIT 1`,
      [LAHORE],
    );
    const wasStopped = write.code === PERMISSION_DENIED || (write.code === null && write.rowCount === 0); // 0: no row of ours to copy
    if (!wasStopped) leaks.push(`${table}: Karachi could write a row for another company (${write.code ?? "saved"})`);

    // No company at all: see nothing (fail closed). Clearing the setting is
    // what a call that forgot to set its company would find.
    await client.query("SELECT set_config('app.tenant_id', '', true)");
    const none = await probe(`SELECT count(*)::int AS n FROM ${table}`);
    if (none.rows[0]?.n > 0) leaks.push(`${table}: a call with no company saw ${none.rows[0].n} row(s)`);
  }
  return leaks;
}

describe("the data matrix, tables", () => {
  // Each test runs in its own transaction, which is undone afterwards, planted
  // bugs included.
  beforeEach(async () => {
    client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
    // The Workers socket reports its own closing as an error (see src/db.ts).
    client.on("error", () => {});
    await client.connect();
    await client.query("BEGIN");
  });
  afterEach(async () => {
    await client.query("ROLLBACK");
    await client.end();
  });

  it("runs as the connector role, which can't skip row-level security", async () => {
    const { rows } = await client.query("SELECT current_user AS name, rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user");
    expect(rows).toEqual([{ name: "stockroom_app", rolbypassrls: false, rolsuper: false }]);
  });

  it("covers every business table, and finds no leak", async () => {
    expect(await businessTables()).toEqual([
      "public.categories", "public.company_settings", "public.customers", "public.order_items", "public.orders", "public.products", "public.tenants",
      "staging.flat_sales", "staging.order_lines_2nf", "staging.orders_2nf", "staging.sales_1nf",
    ]);
    expect(await dataMatrix()).toEqual([
      // The connector role has no rights on the staging steps it never uses,
      // so it sees none of their rows, even its own. That is least privilege.
      "staging.order_lines_2nf: Karachi can't see its own rows",
      "staging.orders_2nf: Karachi can't see its own rows",
      "staging.sales_1nf: Karachi can't see its own rows",
    ]);
  });

  it("catches planted bug 1: a policy whose WITH CHECK is true", async () => {
    // Plant it as the owner, inside this test's transaction (undone afterwards).
    await client.query("SET LOCAL ROLE postgres");
    await client.query("ALTER POLICY one_company ON public.orders WITH CHECK (true)");
    await client.query("SET LOCAL ROLE stockroom_app");
    expect(await dataMatrix()).toContainEqual(expect.stringMatching(/^public\.orders: Karachi could write a row for another company/));
  });

  it("catches planted bug 2: a query outside forTenant, which never sets the company", async () => {
    const leaks = await dataMatrix(async () => {});
    // Row-level security fails closed, so nothing leaks, but the tool goes
    // blind: Karachi sees none of its own orders. The matrix notices.
    expect(leaks).toContain("public.orders: Karachi can't see its own rows");
    expect(leaks.some((l) => l.includes("another company"))).toBe(false);
  });

  it("can't catch planted bug 3, a query with no org_id in its WHERE: row-level security hides it", async () => {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [KARACHI]);
    const correct = await client.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [KARACHI]);
    const buggy = await client.query("SELECT count(*)::int AS n FROM orders");
    // Same answer: through the connector role, the missing filter changes
    // nothing that any test here can see. test/query-check.test.ts catches it.
    expect(buggy.rows).toEqual(correct.rows);
  });
});

// The same idea through the front door: every tool, called as one company.
// A tool missing from SAMPLE fails the test, so a new tool can't skip the matrix.
// Each entry gives the arguments for Karachi, then for Lahore. Where a tool
// takes a name or a number, each company asks for the OTHER company's.
const same = (args: Record<string, unknown>) => [args, args] as const;
const SAMPLE: Record<string, readonly [Record<string, unknown>, Record<string, unknown>]> = {
  describe_schema: same({}),
  answer_business_question: same({ question: "best_customers", limit: 50 }),
  compare_designs: same({ question: "revenue_by_customer" }),
  list_company_members: same({}),
  list_my_companies: same({}),
  get_company_settings: same({}),
  // Both send nothing to change or remove here: test/tenancy/ tries them for real.
  update_company_settings: same({}),
  invite_member: same({ email: "nobody" }),
  remove_member: same({ email: "nobody@example.test" }),
  list_orders: same({ limit: 50 }),
  get_order: [{ orderNo: "LT-1" }, { orderNo: "SO-1001" }],
  get_sales_summary: same({ by: "customer", limit: 50 }),
  // The write must find neither the other company's customer nor its product.
  create_order: [
    { customer: "Secret Customer", lines: [{ product: "Secret Product", quantity: 1 }] },
    { customer: "Clifton Mart", lines: [{ product: "Basmati Rice 5kg", quantity: 1 }] },
  ],
};

describe("the data matrix, tools", () => {
  it("gives Karachi nothing of Lahore's from any tool, and the other way round", async () => {
    const { tools } = (await mcp("tools/list")).result;
    for (const { name } of tools as { name: string }[]) {
      if (name === "describe_schema") {
        // The design is the same for every company and holds no rows (its
        // notes mention SO-1001 as an example), so both must get the same answer.
        expect(await callTool(name, {}, CAROL)).toEqual(await callTool(name, {}, ALICE));
        continue;
      }
      const pair = SAMPLE[name];
      expect(pair, `add ${name} to the data matrix`).toBeDefined();
      for (const [who, other, args] of [
        [ALICE, /Secret|LT-1|s@secret/, pair![0]],
        [CAROL, /Clifton|Basmati|SO-1\d{3}|Karachi/, pair![1]],
      ] as const) {
        // Words we sent ourselves can come back in an error; they reveal nothing.
        let text = JSON.stringify(await callTool(name, args, who));
        for (const value of JSON.stringify(args).match(/"[^"]{4,}"/g) ?? []) text = text.replaceAll(value.slice(1, -1), "<input>");
        expect(text, `${name} as ${who.orgId}`).not.toMatch(other);
      }
    }
  });
});
