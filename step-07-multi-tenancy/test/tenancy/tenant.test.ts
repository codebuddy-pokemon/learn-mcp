import { describe, expect, it, vi } from "vitest";
import { openCursor, sealCursor } from "../../src/cursor";
import { fiscalYear } from "../../src/settings";
import { resolveTenant, tenantEnvelope, tenantKey, tenantObjectName, TenantEnvelopeSchema, type TenantLookups } from "../../src/tenant";
import { ALICE, BOB, CAROL, ERUM } from "../mcp";

// The tenant module on its own: the context, and the names that carry it.

describe("resolveTenant", () => {
  const claimed = { orgId: "oKarachiFoods", userId: "uAlice", requestId: "r1" };
  const lookups = (role: "admin" | "member" | null): TenantLookups => ({
    role: vi.fn(async () => role),
    route: vi.fn(async () => ({ tier: "shared" as const, database: "HYPERDRIVE" as const })),
  });

  it("gives company, person, role, tier and database in one object", async () => {
    expect(await resolveTenant(claimed, lookups("member"))).toEqual({ ...claimed, role: "member", tier: "shared", database: "HYPERDRIVE" });
  });

  it("stops at someone who isn't a member, before it looks for any database", async () => {
    const none = lookups(null);
    expect(await resolveTenant(claimed, none)).toBeNull();
    expect(none.route).not.toHaveBeenCalled();
  });

  it("opens an envelope with the role of today, not the role from when it was sent", async () => {
    const envelope = tenantEnvelope(ALICE); // Alice was an admin when the work started
    expect(await resolveTenant(envelope, lookups("member"))).toMatchObject({ role: "member" }); // demoted since
    expect(await resolveTenant(envelope, lookups(null))).toBeNull(); // removed since
  });
});

describe("names that carry the company", () => {
  it("starts every key with the company", () => {
    expect(tenantKey(ALICE, "settings")).toBe("org:oKarachiFoods:settings");
    expect(tenantKey(CAROL, "settings")).not.toBe(tenantKey(ALICE, "settings"));
  });

  it("can't be tricked into another company's key by a part that holds a colon", () => {
    expect(tenantKey(ALICE, "x:org:oLahoreTraders:settings")).toBe("org:oKarachiFoods:x%3Aorg%3AoLahoreTraders%3Asettings");
    expect(() => tenantKey({ orgId: "oKarachiFoods:settings" }, "x")).toThrow();
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow();
    expect(() => tenantKey(ALICE, "")).toThrow();
  });

  it("names one Durable Object per person per company", () => {
    expect(tenantObjectName(ALICE)).toBe("org:oKarachiFoods:user:uAlice");
    // The same person in two companies gets two objects.
    expect(tenantObjectName({ ...ALICE, orgId: "oLahoreTraders" })).not.toBe(tenantObjectName(ALICE));
  });

  it("puts company, person and request in an envelope, and no role", () => {
    expect(tenantEnvelope(ERUM)).toEqual({ orgId: "oHyperMart", userId: "uErum", requestId: "test" });
    expect(TenantEnvelopeSchema.safeParse({ userId: "uErum", requestId: "test" }).success).toBe(false);
  });
});

describe("the page handle", () => {
  const position = { date: "2026-12-01", id: "42" };
  it("opens only for the person and company it was made for", async () => {
    const handle = await sealCursor("secret", ALICE, position);
    expect(await openCursor("secret", ALICE, handle)).toEqual(position);
    expect(await openCursor("secret", BOB, handle)).toBeNull(); // a colleague
    expect(await openCursor("secret", { ...ALICE, orgId: CAROL.orgId }, handle)).toBeNull(); // the same person, other company
    const changed = handle.replace(/^[^.]+/, btoa(JSON.stringify({ v: 2, date: "2020-01-01", id: "1" })).replace(/=+$/, ""));
    expect(await openCursor("secret", ALICE, changed)).toBeNull();
  });
});

describe("the financial year", () => {
  it("follows each company's own start month", () => {
    expect(fiscalYear(7, "current", "2026-12-31")).toEqual({ from: "2026-07-01", to: "2027-06-30" });
    expect(fiscalYear(7, "current", "2026-06-30")).toEqual({ from: "2025-07-01", to: "2026-06-30" });
    expect(fiscalYear(1, "previous", "2026-12-31")).toEqual({ from: "2025-01-01", to: "2025-12-31" });
    expect(fiscalYear(3, "previous", "2024-05-01")).toEqual({ from: "2023-03-01", to: "2024-02-29" });
  });
});
