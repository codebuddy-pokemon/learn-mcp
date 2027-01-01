import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compareDesigns, COMPARISON_NAMES } from "../src/compare";
import { InputProblem, type Query } from "../src/db";
import { createOrder, getOrder, listOrders } from "../src/orders";
import { answerQuestion, QUESTION_NAMES, salesPeriod } from "../src/questions";
import { TENANT_ROUTE_SQL } from "../src/router";
import { READ_SETTINGS_SQL } from "../src/settings";
import { ALICE, CAROL } from "./mcp";

// The query check: runs the tools' own query functions as a role that SKIPS
// row-level security, with no company set. Now nothing but each query's own
// WHERE org_id = $1 keeps the companies apart, so a query that forgot it shows
// the other company's rows here. The data matrix can't see that bug, because
// through the connector role the database still hides those rows
// (test/data-matrix.test.ts, planted bug 3). Each check catches what the other
// misses, so both run on every change.

const KARACHI = ALICE.orgId;
const LAHORE = CAROL.orgId;
const KARACHI_MARKS = /Clifton|Basmati|SO-1\d{3}/;
const LAHORE_MARKS = /Secret|LT-1/;
const YEAR = { from: "2025-01-01", to: "2026-12-31" };

let client: Client;
beforeEach(async () => {
  client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  client.on("error", () => {});
  await client.connect();
  await client.query("BEGIN");
  // postgres is a superuser here, which skips row-level security, like a role
  // with BYPASSRLS. Only for this transaction, which is undone afterwards.
  await client.query("SET LOCAL ROLE postgres");
});
afterEach(async () => {
  await client.query("ROLLBACK");
  await client.end();
});

const bypass: Query = async (sql, params = []) => (await client.query(sql, params)).rows;

// Everything every tool can ask the database, for one company.
async function everyToolQuery(query: Query, orgId: string) {
  const answers: unknown[] = [await salesPeriod(query, orgId)];
  for (const name of QUESTION_NAMES) answers.push(await answerQuestion(query, orgId, name, YEAR, 50));
  for (const name of COMPARISON_NAMES) answers.push(await compareDesigns(query, orgId, name));
  answers.push(await listOrders(query, orgId, {}, 50, null));
  answers.push(await listOrders(query, orgId, { customer: "e", product: "e" }, 50, null));
  answers.push(await getOrder(query, orgId, orgId === KARACHI ? "LT-1" : "SO-1001"));
  // create_order looks the customer and product up first. With the other
  // company's names it must find neither, and stop before writing.
  const theirs = orgId === KARACHI ? { customer: "Secret Customer", product: "Secret Product" } : { customer: "Clifton Mart", product: "Basmati Rice 5kg" };
  const write = await createOrder(query, orgId, { customer: theirs.customer, lines: [{ product: theirs.product, quantity: 1 }] }).catch((e: unknown) => e);
  expect(write).toBeInstanceOf(InputProblem);
  answers.push((write as Error).message.replace(theirs.customer, "<input>"));
  return JSON.stringify(answers);
}

describe("the query check", () => {
  it("runs as a role that skips row-level security", async () => {
    const { rows } = await client.query("SELECT rolsuper OR rolbypassrls AS skips FROM pg_roles WHERE rolname = current_user");
    expect(rows).toEqual([{ skips: true }]);
  });

  it("finds every tool query filtered by its own company", async () => {
    const karachi = await everyToolQuery(bypass, KARACHI);
    expect(karachi).toMatch(KARACHI_MARKS); // it really reads data
    expect(karachi).not.toMatch(LAHORE_MARKS);
    const lahore = await everyToolQuery(bypass, LAHORE);
    expect(lahore).toMatch(LAHORE_MARKS);
    expect(lahore).not.toMatch(KARACHI_MARKS);
  });

  it("finds the settings and the router's query filtered too", async () => {
    expect(await bypass(READ_SETTINGS_SQL, [KARACHI])).toEqual([{ currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 50_000 }]);
    expect(await bypass(TENANT_ROUTE_SQL, [KARACHI])).toEqual([{ tier: "shared", database: "HYPERDRIVE" }]);
  });

  it("catches planted bug 3: a tool query with no org_id in its WHERE", async () => {
    // Plant it: the shared sales query loses its company filter.
    const planted: Query = (sql, params) => bypass(sql.replace("WHERE i.org_id = $1 AND", "WHERE $1::text IS NOT NULL AND"), params);
    const top = JSON.stringify(await answerQuestion(planted, KARACHI, "top_products", YEAR, 50));
    expect(top).toMatch(LAHORE_MARKS); // caught: Lahore's product is in Karachi's list

    // The same planted query through the connector role, as the data matrix
    // runs it: row-level security hides Lahore's rows, so nothing shows.
    await client.query("SET LOCAL ROLE stockroom_app");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [KARACHI]);
    const hidden = JSON.stringify(await answerQuestion(planted, KARACHI, "top_products", YEAR, 50));
    expect(hidden).not.toMatch(LAHORE_MARKS);
  });
});
