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

// Vitest runs this once before all the tests, and the function it returns after them.
export default async function setup({ provide }: { provide(key: "databaseUrl", value: string): void }) {
  const database = await startDatabase();
  const client = new Client({ connectionString: database.url });
  await client.connect();
  await applyMigrations(client, "db/migrations");

  // This setup runs as postgres, a superuser, which skips row-level security,
  // like Neon's owner role. Karachi Foods gets the demo year. Lahore Traders gets one order of its own,
  // with a customer and product that Karachi Foods must never see.
  await copyDemoData(client, "oKarachiFoods");
  await copyDemoData(client, "oIslamabadMart");
  await client.query(`
    INSERT INTO customers   (org_id, customer_id, name, email, city) VALUES ('oLahoreTraders', 1, 'Secret Customer', 's@secret.example', 'Lahore');
    INSERT INTO categories  (org_id, category_id, name) VALUES ('oLahoreTraders', 1, 'Secret Category');
    INSERT INTO products    (org_id, product_id, category_id, name, current_price) VALUES ('oLahoreTraders', 1, 1, 'Secret Product', 70);
    INSERT INTO orders      (org_id, order_id, order_no, customer_id, order_date) VALUES ('oLahoreTraders', 1, 'LT-1', 1, '2026-03-10');
    INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ('oLahoreTraders', 1, 1, 1, 10, 70);
    INSERT INTO staging.flat_sales VALUES ('oLahoreTraders', 1, 'LT-1', '2026-03-10', 'Secret Customer', 's@secret.example', 'Lahore', 'Secret Product', 'Secret Category', '10', '70')`);

  // From here on, every connection to this test Postgres acts as the
  // connector role, the way the Worker logs in on Neon: no superuser, no
  // BYPASSRLS, only the rights migration 0005 grants. PGlite runs ONE Postgres
  // session that all its sockets share, so this one SET ROLE covers them all.
  // A test that needs to skip row-level security says so inside its own
  // transaction, with SET LOCAL ROLE postgres (see test/query-check.test.ts).
  await client.query("SET ROLE stockroom_app");
  await client.end();

  provide("databaseUrl", database.url);
  return database.stop;
}

declare module "vitest" {
  interface ProvidedContext {
    databaseUrl: string;
  }
}
