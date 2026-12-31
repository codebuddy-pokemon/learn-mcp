import type { Query } from "./db";

// Asks the old spreadsheet (staging.flat_sales) and the normalized tables the
// same question, and lists where the answers differ and why.
//
// The flat queries are the ones a person would naturally write for the sheet.
// They must skip any cell that isn't a plain number, such as '2; 5', and that
// is part of the point. $1 is the company, from the verified token.

const PLAIN_NUMBERS = `quantity ~ '^[0-9]+$' AND unit_price ~ '^[0-9.]+$'`;
const flat = (label: string) => `
  SELECT ${label} AS label, sum(quantity::int * unit_price::numeric)::float8 AS revenue
  FROM staging.flat_sales
  WHERE org_id = $1 AND ${PLAIN_NUMBERS}
  GROUP BY 1 ORDER BY 2 DESC, 1`;

const normalized = (label: string) => `
  SELECT ${label} AS label, sum(i.quantity * i.unit_price)::float8 AS revenue
  FROM order_items i
  JOIN orders o    ON o.org_id = i.org_id AND o.order_id = i.order_id
  JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  JOIN products p  ON p.org_id = i.org_id AND p.product_id = i.product_id
  WHERE i.org_id = $1
  GROUP BY 1 ORDER BY 2 DESC, 1`;

const COMPARISONS = {
  revenue_by_customer: {
    flat: flat("customer_name || ' (' || customer_city || ')'"),
    normalized: normalized("c.name || ' (' || c.city || ')'"),
  },
  revenue_by_city: { flat: flat("customer_city"), normalized: normalized("c.city") },
  revenue_by_product: { flat: flat("product_name"), normalized: normalized("p.name") },
  revenue_by_month: { flat: flat("to_char(order_date, 'YYYY-MM')"), normalized: normalized("to_char(o.order_date, 'YYYY-MM')") },
} as const;

export type ComparisonName = keyof typeof COMPARISONS;
export const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

type Total = { label: string; revenue: number };

export async function compareDesigns(query: Query, orgId: string, name: ComparisonName) {
  // One after another, not at the same time: they share one connection.
  const flatRows = await query<Total>(COMPARISONS[name].flat, [orgId]);
  const normalizedRows = await query<Total>(COMPARISONS[name].normalized, [orgId]);

  const inFlat = new Map(flatRows.map((r) => [r.label, r.revenue]));
  const inNormalized = new Map(normalizedRows.map((r) => [r.label, r.revenue]));
  const differences = [...new Set([...inNormalized.keys(), ...inFlat.keys()])]
    .map((label) => ({ label, flat: inFlat.get(label) ?? null, normalized: inNormalized.get(label) ?? null }))
    .filter((d) => d.flat !== d.normalized);

  return {
    flatTotal: total(flatRows),
    normalizedTotal: total(normalizedRows),
    differences,
    anomalies: await findAnomalies(query, orgId),
  };
}

const total = (rows: Total[]) => Math.round(rows.reduce((sum, r) => sum + r.revenue, 0) * 100) / 100;

// What the flat design causes, found in this company's own spreadsheet.
async function findAnomalies(query: Query, orgId: string) {
  const conflictingCities = await query<{ customer: string; cities: string[]; cityNow: string }>(
    `SELECT f.customer_name AS customer, array_agg(DISTINCT f.customer_city) AS cities, c.city AS "cityNow"
     FROM staging.flat_sales f
     JOIN customers c ON c.org_id = f.org_id AND c.email = f.customer_email
     WHERE f.org_id = $1
     GROUP BY f.customer_email, f.customer_name, c.city
     HAVING count(DISTINCT f.customer_city) > 1
     ORDER BY 1`,
    [orgId],
  );
  const [crowded] = await query<{ rows: number; example: string | null }>(
    `SELECT count(*)::int AS rows, min(order_no || ': ' || product_name) AS example
     FROM staging.flat_sales WHERE org_id = $1 AND product_name LIKE '%;%'`,
    [orgId],
  );
  const lostIfDeleted = await query<{ product: string; onlyOrder: string }>(
    `SELECT p.name AS product, min(o.order_no) AS "onlyOrder"
     FROM order_items i
     JOIN orders o   ON o.org_id = i.org_id AND o.order_id = i.order_id
     JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
     WHERE i.org_id = $1
     GROUP BY p.product_id, p.name
     HAVING count(DISTINCT i.order_id) = 1
     ORDER BY 1`,
    [orgId],
  );
  return {
    severalValuesInOneCell: { rows: crowded?.rows ?? 0, example: crowded?.example ?? null },
    update: conflictingCities,
    insert: "A new product or customer can't be recorded until its first sale, because every row of the sheet is a sale.",
    delete: lostIfDeleted,
  };
}
