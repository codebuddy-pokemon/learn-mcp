import { describe, expect, it } from "vitest";
import { COMPARISON_NAMES } from "../src/compare";
import { QUESTION_NAMES } from "../src/questions";
import { ALICE, BOB, CAROL, callTool } from "./mcp";

// Tenant isolation: one company must never see another company's sales. The
// company always comes from the verified token, so these tests only change WHO
// calls. Karachi Foods (Alice, Bob) has the demo year. Lahore Traders (Carol)
// has one order, in which every name starts with "Secret".

describe("tenant isolation", () => {
  it("gives each company only its own rows, in every question", async () => {
    for (const question of QUESTION_NAMES) {
      const alice = await callTool("answer_business_question", { question, limit: 50 }, ALICE);
      expect(JSON.stringify(alice), question).not.toContain("Secret");
      const carol = await callTool("answer_business_question", { question, limit: 50 }, CAROL);
      expect(JSON.stringify(carol), question).not.toMatch(/Clifton|Basmati|Spices|SO-1/);
    }
    const carols = await callTool("answer_business_question", { question: "average_order_value" }, CAROL);
    expect(carols.structuredContent.rows).toEqual([{ orders: 1, revenue: 700, average_order: 700 }]);
  });

  it("gives each company only its own rows, in every comparison", async () => {
    for (const question of COMPARISON_NAMES) {
      const alice = await callTool("compare_designs", { question }, ALICE);
      expect(JSON.stringify(alice), question).not.toContain("Secret");
      const carol = await callTool("compare_designs", { question }, CAROL);
      expect(carol.structuredContent, question).toMatchObject({ flatTotal: 700, normalizedTotal: 700, differences: [] });
      expect(JSON.stringify(carol), question).not.toMatch(/Clifton|Basmati|SO-1/);
    }
  });

  it("shares sales inside a company: a member sees the same numbers as the admin", async () => {
    const [alice, bob] = await Promise.all([ALICE, BOB].map((who) => callTool("answer_business_question", { question: "monthly_revenue" }, who)));
    expect(bob.structuredContent).toEqual(alice.structuredContent);
  });

  it("takes no company from tool input: an extra field is ignored, not obeyed", async () => {
    const sneaky = await callTool("answer_business_question", { question: "best_customers", orgId: ALICE.orgId, org_id: ALICE.orgId }, CAROL);
    expect(sneaky.structuredContent.rows).toHaveLength(1);
    expect(sneaky.structuredContent.rows[0].customer).toBe("Secret Customer");
  });
});

describe("list_company_members (admin only)", () => {
  it("refuses a member with a clear 403-style error", async () => {
    const result = await callTool("list_company_members", {}, BOB);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("403");
    expect(result.content[0].text).toContain("admin");
  });
});
