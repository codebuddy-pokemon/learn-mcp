import type { Client } from "pg";

// Copy the demo company's rows into another company, so that a signed-in
// person has something to ask about. The IDs stay the same: every key starts
// with org_id, so the two companies' rows can never be mistaken for each other.
//
// Parents come before children, because foreign keys need their target first.
const TABLES = [
  ["staging.flat_sales", "row_no, order_no, order_date, customer_name, customer_email, customer_city, product_name, category, quantity, unit_price"],
  ["customers", "customer_id, name, email, city"],
  ["categories", "category_id, name"],
  ["products", "product_id, category_id, name, current_price"],
  ["orders", "order_id, order_no, customer_id, order_date"],
  ["order_items", "order_id, line_no, product_id, quantity, unit_price"],
] as const;

// Row-level security is forced on these tables, so even this owner's script
// sees and writes only the company set for the transaction (book lesson 19.8).
// One statement can't read 'demo' and write another company, so each table is
// read as 'demo' first, then written as the new company.
const asCompany = (client: Client, orgId: string) => client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

// Returns the number of order lines copied. All or nothing, in one transaction.
export async function copyDemoData(client: Client, orgId: string): Promise<number> {
  await client.query("BEGIN");
  try {
    await asCompany(client, orgId);
    const existing = await client.query("SELECT 1 FROM orders WHERE org_id = $1 LIMIT 1", [orgId]);
    if (existing.rowCount) throw new Error("That company already has sales data, so nothing was copied.");

    let copied = 0;
    for (const [table, columns] of TABLES) {
      // Table and column names come from the fixed list above. Companies and
      // rows are parameters ($1), never pasted into the SQL.
      await asCompany(client, "demo");
      const { rows } = await client.query<{ rows: unknown[] | null }>(
        `SELECT json_agg(t) AS rows FROM (SELECT ${columns} FROM ${table} WHERE org_id = 'demo') t`,
      );
      await asCompany(client, orgId);
      const result = await client.query(
        `INSERT INTO ${table} (org_id, ${columns})
         SELECT $1, ${columns} FROM json_populate_recordset(NULL::${table}, $2::json)`,
        [orgId, JSON.stringify(rows[0]?.rows ?? [])],
      );
      copied = result.rowCount ?? 0;
    }
    await client.query("COMMIT");
    return copied;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
