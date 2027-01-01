import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The role check: reads the rights of the database roles from Postgres's own
// catalog, so a migration that gives the server too much power fails here.
// It closes the gaps that row-level security doesn't cover (book lesson 19.10).

const APP = "stockroom_app";
let client: Client;
beforeAll(async () => {
  client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  client.on("error", () => {});
  await client.connect();
});
afterAll(() => client.end());

const rows = async (sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows;

// Every table that holds a company's rows.
const BUSINESS_TABLES = `
  SELECT t.oid, format('%I.%I', t.relnamespace::regnamespace, t.relname) AS name, t.relowner
  FROM pg_class t JOIN pg_attribute a ON a.attrelid = t.oid AND a.attname = 'org_id'
  WHERE t.relkind IN ('r', 'p') AND t.relnamespace IN ('public'::regnamespace, 'staging'::regnamespace)`;

describe("the connector role", () => {
  it("is what the Worker logs in as", async () => {
    expect(await rows("SELECT current_user AS name")).toEqual([{ name: APP }]);
  });

  it("can't skip row-level security, and can't make roles or databases", async () => {
    expect(await rows("SELECT rolbypassrls, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = $1", [APP])).toEqual([
      { rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false },
    ]);
  });

  it("can't change the design: no CREATE in any schema, and it owns nothing", async () => {
    expect(await rows("SELECT has_schema_privilege($1, 'public', 'CREATE') AS public, has_schema_privilege($1, 'staging', 'CREATE') AS staging", [APP])).toEqual([
      { public: false, staging: false },
    ]);
    expect(await rows("SELECT relname FROM pg_class WHERE relowner = $1::regrole", [APP])).toEqual([]);
  });

  it("may only read, add orders and save settings: no other UPDATE, and no DELETE or TRUNCATE anywhere", async () => {
    const rights = await rows(
      `SELECT format('%I.%I', t.relnamespace::regnamespace, t.relname) AS "table", p.privilege AS "right"
       FROM pg_class t CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p(privilege)
       WHERE t.relkind IN ('r', 'p', 'v', 'm') AND t.relnamespace IN ('public'::regnamespace, 'staging'::regnamespace)
         AND has_table_privilege($1, t.oid, p.privilege)
       ORDER BY 1, 2`,
      [APP],
    );
    expect(rights).toEqual([
      { table: "public.categories", right: "SELECT" },
      { table: "public.company_settings", right: "INSERT" },
      { table: "public.company_settings", right: "SELECT" },
      { table: "public.company_settings", right: "UPDATE" },
      { table: "public.customers", right: "SELECT" },
      { table: "public.order_items", right: "INSERT" },
      { table: "public.order_items", right: "SELECT" },
      { table: "public.orders", right: "INSERT" },
      { table: "public.orders", right: "SELECT" },
      { table: "public.products", right: "SELECT" },
      { table: "public.tenants", right: "SELECT" },
      { table: "staging.flat_sales", right: "SELECT" },
    ]);
  });
});

describe("row-level security on every business table", () => {
  it("is enabled and forced, with one policy whose USING and WITH CHECK both name the company", async () => {
    const tables = await rows(
      `SELECT b.name, t.relrowsecurity AS enabled, t.relforcerowsecurity AS forced,
              array_agg(p.qual) AS using, array_agg(p.with_check) AS "withCheck", array_agg(p.roles::text) AS roles
       FROM (${BUSINESS_TABLES}) b JOIN pg_class t ON t.oid = b.oid
       LEFT JOIN pg_policies p ON format('%I.%I', p.schemaname, p.tablename) = b.name
       GROUP BY b.name, t.relrowsecurity, t.relforcerowsecurity ORDER BY 1`,
    );
    expect(tables).toHaveLength(11);
    for (const table of tables) {
      expect(table, table.name).toMatchObject({ enabled: true, forced: true, roles: ["{public}"] });
      // A WITH CHECK of true would let a call write rows for any company.
      for (const rule of [...table.using, ...table.withCheck]) expect(rule, table.name).toBe("(org_id = current_setting('app.tenant_id'::text, true))");
    }
  });
});

describe("what row-level security doesn't cover (lesson 19.10)", () => {
  it("gives the connector no SECURITY DEFINER function to call", async () => {
    // Such a function runs with its owner's rights, and so past the policies.
    const found = await rows(
      `SELECT p.oid::regprocedure::text AS name FROM pg_proc p
       WHERE p.prosecdef AND p.pronamespace IN ('public'::regnamespace, 'staging'::regnamespace)
         AND has_function_privilege($1, p.oid, 'EXECUTE')`,
      [APP],
    );
    expect(found).toEqual([]);
  });

  it("gives the connector no view that reads as its owner, and no materialized view", async () => {
    // A view without security_invoker reads its tables with the view owner's
    // rights. A materialized view is a copy that has no policies at all.
    const found = await rows(
      `SELECT format('%I.%I', c.relnamespace::regnamespace, c.relname) AS name FROM pg_class c
       WHERE c.relnamespace IN ('public'::regnamespace, 'staging'::regnamespace)
         AND (c.relkind = 'm' OR (c.relkind = 'v' AND NOT coalesce('security_invoker=true' = ANY(c.reloptions), false)))
         AND has_table_privilege($1, c.oid, 'SELECT')`,
      [APP],
    );
    expect(found).toEqual([]);
  });

  it("takes TRUNCATE away from the owner too, because row-level security doesn't apply to it", async () => {
    // Read from each table's list of granted rights (its ACL). A superuser
    // owner would skip the list anyway, so the list is what must be right.
    const ownerTruncates = await rows(
      `SELECT b.name FROM (${BUSINESS_TABLES}) b JOIN pg_class t ON t.oid = b.oid
       CROSS JOIN LATERAL aclexplode(coalesce(t.relacl, acldefault('r', t.relowner))) acl
       WHERE acl.grantee = b.relowner AND acl.privilege_type = 'TRUNCATE'`,
    );
    expect(ownerTruncates).toEqual([]);
  });
});
