import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { fiscalYear } from "../src/settings";
import { ALICE, CAROL, DANA, callTool, mcp } from "./mcp";

// list_orders, get_order, get_sales_summary and create_order. Karachi Foods
// (Alice) has the demo year: 114 orders, PKR 1,702,055, counted outside the
// database. New orders are only ever saved in Islamabad Mart (Dana), a copy of
// the same year, so no other test's numbers move.

type Row = { orderNo: string; date: string; customer: string };

describe("list_orders", () => {
  it("gives a small first page, newest first, with totals for everything that matches", async () => {
    const { structuredContent: page } = await callTool("list_orders", {});
    expect(page.orders).toHaveLength(20);
    expect(page.orders[0]).toMatchObject({ orderNo: "SO-1114", date: "2026-12-27", customer: "Bismillah Traders", lines: 3 });
    expect(page.matching).toEqual({ orders: 114, revenue: 1_702_055 });
    expect(page.nextCursor).toEqual(expect.any(String));
    expect(Object.keys(page).sort()).toEqual(["currency", "dataCovers", "matching", "nextCursor", "orders"]);
    const dates = page.orders.map((o: Row) => o.date);
    expect([...dates].sort().reverse()).toEqual(dates);
  });

  it("pages through every order exactly once, and the last page says so", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let total = 0;
    for (let pages = 0; pages < 10; pages++) {
      const { structuredContent: page } = await callTool("list_orders", { limit: 50, ...(cursor ? { cursor } : {}) });
      seen.push(...page.orders.map((o: Row) => o.orderNo));
      total += page.orders.reduce((sum: number, o: { total: number }) => sum + o.total, 0);
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(seen).toHaveLength(114);
    expect(new Set(seen).size).toBe(114);
    expect(total).toBe(1_702_055);
  });

  it("filters by customer, product and dates, as plain text", async () => {
    const clifton = (await callTool("list_orders", { customer: "clifton", limit: 50 })).structuredContent;
    expect(new Set(clifton.orders.map((o: Row) => o.customer))).toEqual(new Set(["Clifton Mart"]));
    expect(clifton.matching.revenue).toBe(372_390);

    const saffron = (await callTool("list_orders", { product: "saffron" })).structuredContent;
    expect(saffron.orders.map((o: Row) => o.orderNo)).toEqual(["SO-1035"]);

    const november = (await callTool("list_orders", { from: "2026-11-01", to: "2026-11-30" })).structuredContent;
    expect(november.matching).toEqual({ orders: 12, revenue: 199_495 });

    // % is a wildcard in SQL. Here it is only a character, which no name has.
    expect((await callTool("list_orders", { customer: "%" })).structuredContent.matching.orders).toBe(0);
  });

  it("explains a cursor it didn't give out, and a period that runs backwards", async () => {
    for (const args of [{ cursor: "not-a-cursor" }, { cursor: `${btoa('{"date":"2026-01-01","id":"1; DROP TABLE orders"}')}.AAAA` }, { from: "2026-12-01", to: "2026-01-01" }]) {
      const result = await callTool("list_orders", args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
      expect(result.content[0].text).toMatch(/nextCursor|backwards/);
    }
  });
});

describe("get_order", () => {
  it("shows one order with every line and the price paid", async () => {
    const { structuredContent: order } = await callTool("get_order", { orderNo: "SO-1090" });
    expect(order).toMatchObject({ orderNo: "SO-1090", total: 76_760, largeOrder: true }); // above Karachi's 50,000
    expect(order.lines.reduce((sum: number, l: { lineTotal: number }) => sum + l.lineTotal, 0)).toBe(76_760);
  });

  it("answers the same for another company's order as for one that doesn't exist", async () => {
    // LT-1 is Lahore Traders' real order. SO-9999 exists nowhere.
    const theirs = await callTool("get_order", { orderNo: "LT-1" }, ALICE);
    const nobodys = await callTool("get_order", { orderNo: "SO-9999" }, ALICE);
    expect(theirs.isError).toBe(true);
    expect(theirs.content[0].text.replace("LT-1", "#")).toBe(nobodys.content[0].text.replace("SO-9999", "#"));
    expect((await callTool("get_order", { orderNo: "SO-1001" }, CAROL)).content[0].text).toContain("There is no order SO-1001 in your company");
  });
});

describe("get_sales_summary", () => {
  it("totals by month, product and customer, with the period's totals", async () => {
    const months = (await callTool("get_sales_summary", { by: "month" })).structuredContent;
    expect(months.rows).toHaveLength(12);
    expect(months.totals).toEqual({ orders: 114, revenue: 1_702_055, averageOrder: 14_930.31 });
    expect(months.rows[10]).toEqual({ month: "2026-11", orders: 12, revenue: 199_495 });

    const products = (await callTool("get_sales_summary", { by: "product", limit: 1 })).structuredContent;
    expect(products.rows[0]).toMatchObject({ product: "Basmati Rice 5kg", revenue: 416_850 });
    expect(products.moreRows).toBe(true);

    // Karachi's financial year starts in July, so "current" is July to June.
    const year = (await callTool("get_sales_summary", { by: "month", fiscalYear: "current" })).structuredContent;
    expect(year.period).toEqual(fiscalYear(7, "current", new Date().toISOString().slice(0, 10)));
    expect((await callTool("get_sales_summary", { by: "month", fiscalYear: "current", from: "2026-01-01" })).isError).toBe(true);

    const november = (await callTool("get_sales_summary", { by: "customer", from: "2026-11-01", to: "2026-11-30", limit: 1 })).structuredContent;
    expect(november.rows[0]).toMatchObject({ customer: "Al-Madina Store", revenue: 81_000 });
    expect(november.totals.orders).toBe(12);
  });
});

describe("create_order", () => {
  const count = async () => (await callTool("list_orders", { limit: 1 }, DANA)).structuredContent.matching.orders as number;

  it("is marked as a write that destroys nothing and must not be repeated", async () => {
    const { tools } = (await mcp("tools/list")).result;
    expect(tools.find((t: { name: string }) => t.name === "create_order").annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
  });

  it("saves the order and all its lines, at today's catalog price, with the next number", async () => {
    const before = await count();
    const result = await callTool(
      "create_order",
      {
        customer: "clifton mart",
        orderDate: "2026-12-30",
        lines: [
          { product: "Basmati Rice 5kg", quantity: 2 },
          { product: "cooking oil 5l", quantity: 1 },
        ],
        // Not in the schema, so it is dropped: nobody can set a price.
        unitPrice: 1,
      },
      DANA,
    );
    expect(result.isError).toBeFalsy();
    const order = result.structuredContent;
    expect(order).toMatchObject({ orderNo: "SO-1115", date: "2026-12-30", customer: "Clifton Mart" });
    expect(order.lines.map((l: { product: string; unitPrice: number }) => [l.product, l.unitPrice])).toEqual([
      ["Basmati Rice 5kg", 1990],
      ["Cooking Oil 5L", 2825],
    ]);
    expect(order.total).toBe(2 * 1990 + 2825);
    expect(await count()).toBe(before + 1);
    expect((await callTool("get_order", { orderNo: "SO-1115" }, DANA)).structuredContent.total).toBe(order.total);
  });

  it("saves nothing when one line is wrong, and lists the products to choose from", async () => {
    const before = await count();
    const result = await callTool(
      "create_order",
      { customer: "Clifton Mart", lines: [{ product: "Basmati Rice 5kg", quantity: 1 }, { product: "Golden Saffron", quantity: 1 }] },
      DANA,
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('"Golden Saffron"');
    expect(result.content[0].text).toContain("Saffron 1g");
    expect(await count()).toBe(before);
  });

  it("refuses an unknown customer, a future date and a bad quantity, saving nothing", async () => {
    const before = await count();
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const cases = [
      { customer: "Nobody Stores", lines: [{ product: "Saffron 1g", quantity: 1 }] },
      { customer: "Clifton Mart", orderDate: tomorrow, lines: [{ product: "Saffron 1g", quantity: 1 }] },
      { customer: "Clifton Mart", lines: [{ product: "Saffron 1g", quantity: 0 }] },
      { customer: "Clifton Mart", lines: [] },
    ];
    for (const args of cases) expect((await callTool("create_order", args, DANA)).isError, JSON.stringify(args)).toBe(true);
    expect(await count()).toBe(before);
  });

  it("gives two orders saved at the same moment two different numbers", async () => {
    const args = { customer: "Saddar Provision House", lines: [{ product: "Mango Juice 1L", quantity: 3 }] };
    const results = await Promise.all([callTool("create_order", args, DANA), callTool("create_order", args, DANA)]);
    const numbers = results.map((r) => r.structuredContent.orderNo);
    expect(new Set(numbers).size).toBe(2);
  });

  it("keeps nothing of a write that fails halfway: the transaction is all or nothing", async () => {
    const dana = { connectionString: env.HYPERDRIVE.connectionString, orgId: DANA.orgId };
    const before = await count();
    await expect(
      forTenant(
        dana,
        async (query) => {
          await query("INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ($1, 'HALF-1', 1, current_date)", [DANA.orgId]);
          // The second statement fails: order 999999 doesn't exist, so the
          // foreign key refuses the line. The order above must go too.
          await query("INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, 999999, 1, 1, 1, 1)", [DANA.orgId]);
        },
        "write",
      ),
    ).rejects.toThrow("could not answer");
    expect(await count()).toBe(before);
    expect((await callTool("get_order", { orderNo: "HALF-1" }, DANA)).isError).toBe(true);
  });
});
