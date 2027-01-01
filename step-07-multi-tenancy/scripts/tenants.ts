import type { Client } from "pg";
import { isDatabaseName, SHARED_DATABASE, type DatabaseName } from "../src/databases.ts";
import { asCompany } from "./connect.ts";

// What the operator's scripts share about companies.

// Every table that holds a company's rows, found in the catalog, so a table
// added later can't be forgotten when a company leaves. Children come first:
// a row can't be deleted while another row still points at it.
export async function businessTables(client: Client): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    `SELECT format('%I.%I', t.relnamespace::regnamespace, t.relname) AS name
     FROM pg_class t JOIN pg_attribute a ON a.attrelid = t.oid AND a.attname = 'org_id'
     WHERE t.relkind IN ('r', 'p') AND t.relnamespace IN ('public'::regnamespace, 'staging'::regnamespace)
     ORDER BY 1`,
  );
  const first = ["staging.order_lines_2nf", "public.order_items", "public.orders", "public.products"];
  const place = (name: string) => (first.includes(name) ? first.indexOf(name) : first.length);
  return rows.map((r) => r.name).sort((a, b) => place(a) - place(b));
}

// Rows per table for one company, without the tables that have none.
export async function countRows(client: Client, orgId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  await client.query("BEGIN READ ONLY");
  try {
    await asCompany(client, orgId);
    for (const table of await businessTables(client)) {
      const { rows } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [orgId]);
      if (rows[0]!.n > 0) counts[table] = rows[0]!.n;
    }
  } finally {
    await client.query("ROLLBACK");
  }
  return counts;
}

// Delete everything one company has in this database, all or nothing.
export async function deleteCompany(client: Client, orgId: string): Promise<void> {
  await client.query("BEGIN");
  try {
    await asCompany(client, orgId);
    for (const table of await businessTables(client)) await client.query(`DELETE FROM ${table} WHERE org_id = $1`, [orgId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

// Give a company a database of its own. Refused once it has rows in the shared
// one: from then on nobody would see them, so they would have to move first.
export async function dedicate(shared: Client, orgId: string, database: DatabaseName): Promise<void> {
  if (database === SHARED_DATABASE) throw new Error("The shared database can't be dedicated to one company.");
  const existing = await countRows(shared, orgId);
  if (existing["public.tenants"]) throw new Error("That company already has a line in the tenants table, so nothing was changed.");
  if (Object.keys(existing).length > 0) throw new Error("That company already has data in the shared database, so nothing was changed. Move or delete it first.");
  await shared.query("BEGIN");
  try {
    await asCompany(shared, orgId);
    await shared.query("INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', $2)", [orgId, database]);
    await shared.query("COMMIT");
  } catch (error) {
    await shared.query("ROLLBACK");
    throw error;
  }
}

// Where a company's data belongs, the way the Worker's router decides it.
export async function databaseOf(shared: Client, orgId: string): Promise<DatabaseName> {
  await shared.query("BEGIN READ ONLY");
  try {
    await asCompany(shared, orgId);
    const { rows } = await shared.query<{ database: string }>("SELECT database_binding AS database FROM tenants WHERE org_id = $1", [orgId]);
    const name = rows[0]?.database ?? SHARED_DATABASE;
    if (!isDatabaseName(name)) throw new Error(`The tenants table names a database this step doesn't have: ${name}.`);
    return name;
  } finally {
    await shared.query("ROLLBACK");
  }
}
