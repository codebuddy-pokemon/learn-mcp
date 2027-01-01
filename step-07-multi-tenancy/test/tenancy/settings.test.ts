import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../src/settings";
import { tenantKey, type TenantContext } from "../../src/tenant";
import { callTool } from "../mcp";

// Company settings: saved in the company's own database, copied in KV.
// These companies exist only in this file, one in each database.
const company = (orgId: string, dedicated: boolean): { admin: TenantContext; member: TenantContext } => {
  const place = dedicated ? ({ tier: "enterprise", database: "HYPERDRIVE_DEDICATED_1" } as const) : ({ tier: "shared", database: "HYPERDRIVE" } as const);
  return {
    admin: { orgId, userId: "uAdmin", role: "admin", requestId: "test", ...place },
    member: { orgId, userId: "uMember", role: "member", requestId: "test", ...place },
  };
};

describe.each([
  ["shared tier", "oSettingsShared", false],
  ["dedicated tier", "oSettingsDedicated", true],
])("company settings, %s", (_, orgId, dedicated) => {
  const { admin, member } = company(orgId, dedicated);
  const read = async (who = member) => (await callTool("get_company_settings", {}, who)).structuredContent;

  it("starts with the defaults, changes only what the admin gives, and everyone sees it at once", async () => {
    expect(await read()).toEqual(DEFAULT_SETTINGS); // now copied in KV
    const saved = await callTool("update_company_settings", { currency: "aed" }, admin);
    expect(saved.structuredContent).toEqual({ ...DEFAULT_SETTINGS, currency: "AED" });
    // The old copy was cleared, so the next read has the new value.
    expect(await env.COMPANY_CACHE.get(tenantKey(admin, "settings"))).toBeNull();
    expect(await read()).toEqual({ ...DEFAULT_SETTINGS, currency: "AED" });
    await callTool("update_company_settings", { salesThreshold: 1_000, fiscalYearStartMonth: 1 }, admin);
    expect(await read()).toEqual({ currency: "AED", fiscalYearStartMonth: 1, salesThreshold: 1_000 });
    // The sales tools use it.
    expect((await callTool("list_orders", {}, member)).structuredContent.currency).toBe("AED");
  });

  it("refuses a member with a 403-style error, and changes nothing", async () => {
    const before = await read();
    const refused = await callTool("update_company_settings", { currency: "USD" }, member);
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/403.*only company admins/);
    expect(await read()).toEqual(before);
  });

  it("refuses values that make no sense, and an empty change", async () => {
    for (const args of [{ currency: "RUPEES" }, { fiscalYearStartMonth: 13 }, { salesThreshold: -1 }, {}]) {
      expect((await callTool("update_company_settings", args, admin)).isError, JSON.stringify(args)).toBe(true);
    }
  });

  it("doesn't trust a broken copy in KV: it reads the database", async () => {
    const before = await read();
    await env.COMPANY_CACHE.put(tenantKey(admin, "settings"), '{"currency":"<script>"}');
    expect(await read()).toEqual(before);
  });
});

describe("a company with no sales", () => {
  it("is told that no sales are loaded, not that it has zero orders", async () => {
    const result = await callTool("list_orders", {}, company("oBrandNew", false).member);
    expect(result.structuredContent.dataCovers).toBeNull();
    expect(result.content[0].text).toContain("isn't the same as zero sales");
  });
});
