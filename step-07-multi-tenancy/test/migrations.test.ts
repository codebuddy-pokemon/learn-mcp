import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { directUrl } from "../scripts/connect.ts";
import { copyDemoData } from "../scripts/copy-demo.ts";
import { applyMigrations } from "../scripts/migrations.ts";
import { countRows, databaseOf, dedicate, deleteCompany } from "../scripts/tenants.ts";
import { startDatabase } from "./database.ts";

let database: Awaited<ReturnType<typeof startDatabase>>;
let client: Client;
beforeAll(async () => {
  database = await startDatabase();
  client = new Client({ connectionString: database.url });
  await client.connect();
});
afterAll(async () => {
  await client.end();
  await database.stop();
});

// Postgres's code for each kind of refusal (book field guide F1).
const refused = async (sql: string) => client.query(sql).then(() => "accepted", (error: { code: string }) => error.code);
const NOT_NULL = "23502", FOREIGN_KEY = "23503", DUPLICATE = "23505", CHECK = "23514";

describe("the migration runner", () => {
  it("applies every file once on an empty database, and nothing the second time", async () => {
    expect((await applyMigrations(client, "db/migrations")).applied).toHaveLength(6);
    const again = await applyMigrations(client, "db/migrations");
    expect(again.applied).toEqual([]);
    expect(again.alreadyApplied).toHaveLength(6);
  });

  it("refuses a file that changed after it ran, and keeps nothing of a file that fails", async () => {
    const folder = await mkdtemp(join(tmpdir(), "migrations-"));
    await cp("db/migrations", folder, { recursive: true });

    await writeFile(join(folder, "0007_broken.sql"), "CREATE TABLE half_done (id int); SELECT * FROM no_such_table;");
    await expect(applyMigrations(client, folder)).rejects.toThrow("0007_broken.sql failed");
    expect(await refused("SELECT * FROM half_done")).toBe("42P01"); // no such table

    const first = join(folder, "0001_flat_sales.sql");
    await writeFile(first, `${await readFile(first, "utf8")}\n-- edited`);
    await expect(applyMigrations(client, folder)).rejects.toThrow("has changed since it ran");
  });

  it("uses Neon's direct address, not the pooled one", () => {
    expect(directUrl("postgresql://me:pw@ep-calm-1-pooler.neon.example/db")).toBe("postgresql://me:pw@ep-calm-1.neon.example/db");
  });
});

describe("the move to third normal form", () => {
  it("loses no sale: 114 orders, 253 lines and PKR 1,702,055, counted outside the database", async () => {
    const { rows } = await client.query(
      "SELECT count(DISTINCT order_id)::int AS orders, count(*)::int AS lines, sum(quantity * unit_price)::float8 AS revenue FROM order_items WHERE org_id = 'demo'",
    );
    expect(rows[0]).toEqual({ orders: 114, lines: 253, revenue: 1_702_055 });
  });

  it("keeps one city per customer: the one on the latest order", async () => {
    const { rows } = await client.query("SELECT city FROM customers WHERE org_id = 'demo' AND name = 'Clifton Mart'");
    expect(rows).toEqual([{ city: "Lahore" }]);
  });

  it("keeps the price of the day when the catalog price changes", async () => {
    const paid = "SELECT sum(quantity * unit_price)::float8 AS revenue FROM order_items WHERE org_id = 'demo'";
    const before = (await client.query(paid)).rows;
    await client.query("UPDATE products SET current_price = current_price * 2 WHERE org_id = 'demo'");
    expect((await client.query(paid)).rows).toEqual(before);
    await client.query("UPDATE products SET current_price = current_price / 2 WHERE org_id = 'demo'");
  });

  it("has org_id in the primary key and in every foreign key of all five tables", async () => {
    const { rows } = await client.query<{ rule: string }>(
      `SELECT pg_get_constraintdef(k.oid) AS rule FROM pg_constraint k JOIN pg_class t ON t.oid = k.conrelid
       WHERE t.relnamespace = 'public'::regnamespace AND t.relname <> 'schema_migrations' AND k.contype IN ('p', 'f')`,
    );
    // The five sales tables and their four links, plus tenants and company_settings.
    expect(rows).toHaveLength(5 + 4 + 2);
    for (const { rule } of rows) expect(rule).toMatch(/KEY \(org_id[,)]/);
  });
});

describe("rules the database enforces", () => {
  it("refuses rows that break the design", async () => {
    await copyDemoData(client, "oOther");
    await client.query("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ('oOther', 900, 'Only Theirs', 'x@y.example', 'Lahore')");

    // The demo company can't put its order on another company's customer.
    expect(await refused("INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ('demo', 'X-1', 900, '2026-01-01')")).toBe(FOREIGN_KEY);
    expect(await refused("INSERT INTO customers (org_id, name, email, city) VALUES ('demo', 'Copy', 'orders@cliftonmart.example', 'Lahore')")).toBe(DUPLICATE);
    expect(await refused("INSERT INTO customers (org_id, name, email) VALUES ('demo', 'No City', 'n@c.example')")).toBe(NOT_NULL);
    expect(await refused("UPDATE order_items SET quantity = 0 WHERE org_id = 'demo'")).toBe(CHECK);
  });

  it("won't load the demo sales into a company twice", async () => {
    await expect(copyDemoData(client, "oOther")).rejects.toThrow("already has sales data");
  });
});

describe("a company comes in, and leaves", () => {
  const BIG = "oBigRetailer", SMALL = "oOther", DEDICATED = "HYPERDRIVE_DEDICATED_1" as const;

  it("moves a new company to a database of its own, and never one that already has data", async () => {
    expect(await databaseOf(client, BIG)).toBe("HYPERDRIVE");
    await dedicate(client, BIG, DEDICATED);
    expect(await databaseOf(client, BIG)).toBe(DEDICATED);
    await expect(dedicate(client, BIG, DEDICATED)).rejects.toThrow("already has a line");
    // Its orders would be left behind, where the router no longer looks.
    await expect(dedicate(client, SMALL, DEDICATED)).rejects.toThrow("already has data");
    await expect(dedicate(client, "oNew", "HYPERDRIVE")).rejects.toThrow("can't be dedicated");
  });

  it("lets the database refuse two companies in one dedicated database, and a mixed-up line", async () => {
    await expect(dedicate(client, "oSecondBig", DEDICATED)).rejects.toMatchObject({ code: DUPLICATE });
    expect(await refused("INSERT INTO tenants (org_id, tier, database_binding) VALUES ('oX', 'enterprise', 'HYPERDRIVE')")).toBe(CHECK);
    expect(await refused("INSERT INTO tenants (org_id, tier, database_binding) VALUES ('oX', 'shared', 'HYPERDRIVE_DEDICATED_1')")).toBe(CHECK);
  });

  it("deletes a leaving company from every table, and nobody else", async () => {
    expect((await countRows(client, SMALL))["public.orders"]).toBe(114);
    const demo = await countRows(client, "demo");
    await deleteCompany(client, SMALL);
    expect(await countRows(client, SMALL)).toEqual({});
    expect(await countRows(client, "demo")).toEqual(demo);
  });
});
