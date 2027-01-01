import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { QUESTION_NAMES } from "../src/questions";
import { ALICE, callTool, mcp } from "./mcp";

// The expected numbers were added up by the script that made the sample
// spreadsheet, not by these queries, so a wrong JOIN or filter shows up here.

const answer = async (question: string, args: Record<string, unknown> = {}) =>
  (await callTool("answer_business_question", { question, ...args })).structuredContent;

describe("answer_business_question", () => {
  it("answers all ten questions", async () => {
    expect(QUESTION_NAMES).toHaveLength(10);
    for (const question of QUESTION_NAMES) {
      const result = await callTool("answer_business_question", { question });
      expect(result.isError, question).toBeFalsy();
      // Every customer bought something in the year, so nobody is inactive.
      if (question !== "inactive_customers") expect(result.structuredContent.rows.length, question).toBeGreaterThan(0);
    }
  });

  it("adds up the year correctly", async () => {
    const months = (await answer("monthly_revenue")).rows;
    expect(months).toHaveLength(12);
    expect(months[10]).toEqual({ month: "2026-11", orders: 12, revenue: 199_495 });
    expect((await answer("average_order_value")).rows).toEqual([{ orders: 114, revenue: 1_702_055, average_order: 14_930.31 }]);
  });

  it("ranks products, customers, categories and orders", async () => {
    const products = await answer("top_products", { limit: 2 });
    expect(products.rows.map((r: { product: string; revenue: number }) => [r.product, r.revenue])).toEqual([
      ["Basmati Rice 5kg", 416_850],
      ["Cooking Oil 5L", 301_800],
    ]);
    expect(products.moreRows).toBe(true);
    expect((await answer("best_customers", { limit: 1 })).rows[0]).toMatchObject({ customer: "Clifton Mart", city: "Lahore", revenue: 372_390 });
    expect((await answer("revenue_by_category")).rows[0]).toEqual({ category: "Rice & Flour", revenue: 711_870, percent_of_total: 41.8 });
    expect((await answer("largest_orders", { limit: 1 })).rows[0]).toMatchObject({ order_no: "SO-1090", total: 76_760 });
  });

  it("keeps to the period, first and last day included", async () => {
    const november = await answer("average_order_value", { from: "2026-11-01", to: "2026-11-30" });
    expect(november.rows[0]).toMatchObject({ orders: 12, revenue: 199_495 });
  });

  it("finds customers who went quiet, and prices that changed", async () => {
    const quiet = await answer("inactive_customers", { from: "2026-06-01", to: "2026-12-31" });
    expect(quiet.rows.map((r: { customer: string }) => r.customer)).toContain("Hyderabad Mini Mart");
    const prices = await answer("price_changes");
    expect(prices.rows).toContainEqual({ product: "Basmati Rice 5kg", lowest_price_paid: 1850, highest_price_paid: 1990, catalog_price: 1990 });
  });

  it("tells zero sales apart from no data loaded", async () => {
    const quiet = await answer("monthly_revenue", { from: "2025-04-01", to: "2025-04-30" });
    expect(quiet.rows).toEqual([{ month: "2025-04", orders: 0, revenue: 0 }]);
    expect(quiet.dataCovers.from).toBe("2026-01-09");

    const newcomer = { ...ALICE, orgId: "oBrandNew" };
    const empty = await callTool("answer_business_question", { question: "top_products" }, newcomer);
    expect(empty.structuredContent.dataCovers).toBeNull();
    expect(empty.content[0].text).toContain("No sales data is loaded");
  });

  it("explains a backwards period, and refuses anything that isn't one of the ten questions", async () => {
    const backwards = await callTool("answer_business_question", { question: "top_products", from: "2026-12-01", to: "2026-01-01" });
    expect(backwards.isError).toBe(true);
    expect(backwards.content[0].text).toContain("backwards");
    for (const args of [
      { question: "SELECT * FROM customers" },
      { question: "top_products", from: "2026-01-01'; DROP TABLE orders; --" },
      { question: "top_products", limit: 5000 },
    ]) {
      expect((await callTool("answer_business_question", args)).isError).toBe(true);
    }
  });
});

describe("describe_schema", () => {
  it("reads the tables, keys and notes from the database itself", async () => {
    const { tables } = (await callTool("describe_schema", {})).structuredContent;
    expect(tables.map((t: { table: string }) => t.table)).toEqual(["customers", "categories", "products", "orders", "order_items"]);
    const items = tables[4];
    expect(items.primaryKey).toEqual(["org_id", "order_id", "line_no"]);
    expect(items.foreignKeys).toContainEqual({ columns: ["org_id", "product_id"], pointsTo: "products", pointsToColumns: ["org_id", "product_id"] });
    expect(items.columns.find((c: { name: string }) => c.name === "unit_price").note).toContain("on purpose");
  });
});

describe("compare_designs", () => {
  it("shows the customer with two cities, and the sales the spreadsheet can't add up", async () => {
    const result = (await callTool("compare_designs", {})).structuredContent;
    expect(result.normalizedTotal).toBe(1_702_055);
    expect(result.flatTotal).toBeLessThan(result.normalizedTotal);
    expect(result.anomalies.update).toContainEqual({ customer: "Clifton Mart", cities: ["Karachi", "Lahore"], cityNow: "Lahore" });
    expect(result.anomalies.severalValuesInOneCell.rows).toBe(6);
    expect(result.anomalies.delete).toEqual([{ product: "Saffron 1g", onlyOrder: "SO-1035" }]);
    expect(result.differences.find((d: { label: string }) => d.label === "Clifton Mart (Karachi)")).toMatchObject({ normalized: null });
  });
});

describe("safety", () => {
  it("marks every tool but the four that write read-only, and no tool accepts SQL or a company", async () => {
    const { tools } = (await mcp("tools/list")).result;
    expect(tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "answer_business_question", "compare_designs", "create_order", "describe_schema",
      "get_company_settings", "get_order", "get_sales_summary", "invite_member", "list_company_members",
      "list_my_companies", "list_orders", "remove_member", "update_company_settings",
    ]);
    for (const tool of tools) {
      const writes = ["create_order", "update_company_settings", "invite_member", "remove_member"].includes(tool.name);
      expect(tool.annotations.readOnlyHint, tool.name).toBe(!writes);
      expect(Object.keys(tool.inputSchema.properties ?? {}).join()).not.toMatch(/sql|org|company|user/i);
    }
  });

  it("lets Postgres itself refuse a write in a read call", async () => {
    const karachi = { connectionString: env.HYPERDRIVE.connectionString, orgId: ALICE.orgId };
    await expect(forTenant(karachi, (query) => query("DELETE FROM order_items"))).rejects.toThrow("could not answer");
    expect((await answer("average_order_value")).rows[0].orders).toBe(114);
  });

  it("keeps the password out of the error when the database can't be reached", async () => {
    await expect(forTenant({ connectionString: "postgresql://me:password@127.0.0.1:1/x?sslmode=disable", orgId: ALICE.orgId }, async () => 1)).rejects.toThrow(/^The sales database could not answer\.$/);
  });
});
