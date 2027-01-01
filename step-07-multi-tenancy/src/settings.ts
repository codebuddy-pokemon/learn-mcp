import { z } from "zod";
import { Forbidden, type Query } from "./db";
import { tenantKey, type Caller } from "./tenant";

// Each company's own rules (book lesson 19.11): data, not code. They live in
// the company's own database, next to its orders, and Workers KV keeps a copy
// under org:<orgId>:settings, because nearly every tool reads them.

export const SettingsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/).describe("Three-letter code of the currency the company's amounts are in, such as PKR."),
  fiscalYearStartMonth: z.number().int().min(1).max(12).describe("The month the company's financial year starts in: 1 is January, 7 is July."),
  salesThreshold: z.number().positive().max(1_000_000_000).describe("An order with a total above this amount counts as a large order."),
});
export type Settings = z.infer<typeof SettingsSchema>;

// Used until a company's admin saves something else.
export const DEFAULT_SETTINGS: Settings = { currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 50_000 };

export const READ_SETTINGS_SQL = `
  SELECT currency, fiscal_year_start_month::int AS "fiscalYearStartMonth", sales_threshold::float8 AS "salesThreshold"
  FROM company_settings WHERE org_id = $1`;

// Insert the company's first line, or change only the fields that were given.
export const SAVE_SETTINGS_SQL = `
  INSERT INTO company_settings AS s (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
  VALUES ($1, coalesce($2::text, $6::text), coalesce($3::int, $7::int), coalesce($4::numeric, $8::numeric), $5)
  ON CONFLICT (org_id) DO UPDATE SET
    currency = coalesce($2::text, s.currency),
    fiscal_year_start_month = coalesce($3::int, s.fiscal_year_start_month),
    sales_threshold = coalesce($4::numeric, s.sales_threshold),
    updated_by = $5, updated_at = now()
  RETURNING currency, fiscal_year_start_month::int AS "fiscalYearStartMonth", sales_threshold::float8 AS "salesThreshold"`;

export type Sales = <T>(work: (query: Query) => Promise<T>, mode?: "read" | "write") => Promise<T>;

// How long a copy may live if clearing it ever fails.
const CACHE_SECONDS = 300;

export async function readSettings(cache: KVNamespace, sales: Sales, caller: Caller): Promise<Settings> {
  const key = tenantKey(caller, "settings");
  // The copy only saves time. If KV fails, or the copy has an old shape, the
  // database still has the answer.
  const copy = SettingsSchema.safeParse(await cache.get(key, "json").catch(() => null));
  if (copy.success) return copy.data;

  const [saved] = await sales((query) => query<Settings>(READ_SETTINGS_SQL, [caller.orgId]));
  const settings = saved ?? DEFAULT_SETTINGS;
  await cache.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS }).catch(() => {});
  return settings;
}

// Admins only. The check is here, beside the write, so no tool can forget it.
export async function saveSettings(cache: KVNamespace, sales: Sales, caller: Caller, changes: Partial<Settings>): Promise<Settings> {
  if (caller.role !== "admin") throw new Forbidden("change the company's settings");
  const saved = await sales(async (query) => {
    const [row] = await query<Settings>(SAVE_SETTINGS_SQL, [
      caller.orgId, changes.currency ?? null, changes.fiscalYearStartMonth ?? null, changes.salesThreshold ?? null, caller.userId,
      DEFAULT_SETTINGS.currency, DEFAULT_SETTINGS.fiscalYearStartMonth, DEFAULT_SETTINGS.salesThreshold,
    ]);
    return row!;
  }, "write");
  // After the commit, never before: a call in between would copy the old values
  // again. KV can take up to a minute to forget a copy everywhere in the world,
  // which is fine for a label or a threshold, and never used to allow a write.
  await cache.delete(tenantKey(caller, "settings")).catch(() => console.error("settings copy not cleared"));
  return saved;
}

// The company's financial year that `today` falls in, or the one before it.
export function fiscalYear(startMonth: number, which: "current" | "previous", today: string): { from: string; to: string } {
  const [year, month] = today.split("-").map(Number) as [number, number];
  const first = (month >= startMonth ? year : year - 1) - (which === "previous" ? 1 : 0);
  const day = (date: Date) => date.toISOString().slice(0, 10);
  // Day 0 of a month is the last day of the month before it.
  return { from: day(new Date(Date.UTC(first, startMonth - 1, 1))), to: day(new Date(Date.UTC(first + 1, startMonth - 1, 0))) };
}
