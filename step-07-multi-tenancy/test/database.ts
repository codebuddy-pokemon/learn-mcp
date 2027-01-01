import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { Client } from "pg";
import { copyDemoData } from "../scripts/copy-demo.ts";
import { applyMigrations } from "../scripts/migrations.ts";

// A Postgres database that belongs to one test run. PGlite is the real Postgres
// engine, packed to run inside Node.js, so there is nothing to install. A mock
// would accept a wrong SQL statement. This doesn't. It starts empty, gets our
// real migrations, and is thrown away at the end.
export async function startDatabase() {
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1", maxConnections: 20 });
  // Port 0 means "any free port". The server says which one it got.
  const port = new Promise<number>((resolve) =>
    server.addEventListener("listening", (event) => resolve((event as CustomEvent<{ port: number }>).detail.port)),
  );
  await server.start();
  const url = `postgresql://postgres:postgres@127.0.0.1:${await port}/postgres?sslmode=disable`;
  return {
    url,
    stop: async () => {
      await server.stop();
      await db.close();
    },
  };
}

// One company with one order, whose names all start with the same word, so a
// test can tell at a glance whose rows it is looking at.
const oneOrder = (orgId: string, word: string, orderNo: string) => `
  INSERT INTO customers   (org_id, customer_id, name, email, city) VALUES ('${orgId}', 1, '${word} Customer', 's@${word.toLowerCase()}.example', 'Lahore');
  INSERT INTO categories  (org_id, category_id, name) VALUES ('${orgId}', 1, '${word} Category');
  INSERT INTO products    (org_id, product_id, category_id, name, current_price) VALUES ('${orgId}', 1, 1, '${word} Product', 70);
  INSERT INTO orders      (org_id, order_id, order_no, customer_id, order_date) VALUES ('${orgId}', 1, '${orderNo}', 1, '2026-03-10');
  INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ('${orgId}', 1, 1, 1, 10, 70);
  INSERT INTO staging.flat_sales VALUES ('${orgId}', 1, '${orderNo}', '2026-03-10', '${word} Customer', 's@${word.toLowerCase()}.example', 'Lahore', '${word} Product', '${word} Category', '10', '70')`;

// Run something in a database as the owner, then leave it in the connector role.
async function prepare(url: string, work: (client: Client) => Promise<void>) {
  const client = new Client({ connectionString: url });
  await client.connect();
  await applyMigrations(client, "db/migrations");
  await work(client);
  // From here on, every connection to this test Postgres acts as the
  // connector role, the way the Worker logs in on Neon: no superuser, no
  // BYPASSRLS, only the rights the migrations gave it. PGlite has one single
  // session that all its sockets share, so this one SET ROLE covers them all.
  // A test that needs to skip row-level security says so inside its own
  // transaction, with SET LOCAL ROLE postgres (see test/query-check.test.ts).
  await client.query("SET ROLE stockroom_app");
  await client.end();
}

// Vitest runs this once before all the tests, and the function it returns after
// them. TWO databases, like the live server: one shared, one dedicated, each
// with the same migrations.
export default async function setup({ provide }: { provide(key: "databaseUrl" | "dedicatedUrl", value: string): void }) {
  const [shared, dedicated] = await Promise.all([startDatabase(), startDatabase()]);
  // This part runs as postgres, a superuser, which skips row-level security,
  // like Neon's owner role. Karachi Foods gets the demo year. Lahore Traders gets
  // one order of its own, with a customer and product Karachi must never see.
  await prepare(shared.url, async (client) => {
    await copyDemoData(client, "oKarachiFoods");
    await copyDemoData(client, "oIslamabadMart");
    await client.query(oneOrder("oLahoreTraders", "Secret", "LT-1"));
    await client.query("INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) VALUES ('oLahoreTraders', 'PKR', 1, 777, 'uCarol'), ('oKarachiFoods', 'PKR', 7, 50000, 'uAlice')");
    // Islamabad Mart has no line in either table: the shared tier, with the default settings.
    await client.query("INSERT INTO tenants (org_id, tier, database_binding) VALUES ('oHyperMart', 'enterprise', 'HYPERDRIVE_DEDICATED_1'), ('oKarachiFoods', 'shared', 'HYPERDRIVE'), ('oLahoreTraders', 'shared', 'HYPERDRIVE')");
  });
  await prepare(dedicated.url, async (client) => {
    await client.query(oneOrder("oHyperMart", "Private", "HM-1"));
    await client.query("INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) VALUES ('oHyperMart', 'USD', 4, 555, 'uErum')");
  });

  provide("databaseUrl", shared.url);
  provide("dedicatedUrl", dedicated.url);
  return async () => {
    await Promise.all([shared.stop(), dedicated.stop()]);
  };
}

declare module "vitest" {
  interface ProvidedContext {
    databaseUrl: string;
    dedicatedUrl: string;
  }
}
