import type { Query } from "./db";

// The ten business questions. Each is a fixed query that a person wrote and
// reviewed. The model picks a name and fills in dates and a limit. It never
// sends SQL.
//
// Every query follows the same rules:
//   $1 is the company, from the verified token. Every table is filtered or
//      joined on org_id, so another company's row can't enter a total.
//   $2 and $3 are the first and last day, both included.
//   $4 is the most rows to return (only in questions that make a list).
// Money is added up exactly (numeric) and turned into a plain number (float8)
// only at the end, because the driver returns numeric as text.

type Question = { about: string; limited: boolean; sql: string };

// The joins that several questions share: each order line of one company in the
// period, with its order, customer, product and category.
const SALES = `
  FROM order_items i
  JOIN orders o     ON o.org_id = i.org_id AND o.order_id = i.order_id
  JOIN customers c  ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  JOIN products p   ON p.org_id = i.org_id AND p.product_id = i.product_id
  JOIN categories g ON g.org_id = p.org_id AND g.category_id = p.category_id
  WHERE i.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date`;

const REVENUE = "sum(i.quantity * i.unit_price)";

export const QUESTIONS = {
  monthly_revenue: {
    about: "orders and revenue for each month",
    limited: false,
    // generate_series lists every month, so a month without sales shows as 0
    // instead of being left out.
    sql: `
      SELECT to_char(m.month, 'YYYY-MM') AS month,
             count(DISTINCT s.order_id)::int AS orders,
             coalesce(sum(s.amount), 0)::float8 AS revenue
      FROM generate_series(date_trunc('month', $2::date), $3::date, interval '1 month') AS m(month)
      LEFT JOIN (SELECT o.order_id, o.order_date, i.quantity * i.unit_price AS amount ${SALES}) s
             ON date_trunc('month', s.order_date) = m.month
      GROUP BY m.month
      ORDER BY m.month`,
  },
  top_products: {
    about: "the products that brought in the most revenue",
    limited: true,
    sql: `
      SELECT p.name AS product, g.name AS category,
             sum(i.quantity)::int AS units, ${REVENUE}::float8 AS revenue
      ${SALES}
      GROUP BY p.product_id, p.name, g.name
      ORDER BY ${REVENUE} DESC, p.name
      LIMIT $4`,
  },
  best_customers: {
    about: "the customers who bought the most",
    limited: true,
    sql: `
      SELECT c.name AS customer, c.city,
             count(DISTINCT o.order_id)::int AS orders, ${REVENUE}::float8 AS revenue
      ${SALES}
      GROUP BY c.customer_id, c.name, c.city
      ORDER BY ${REVENUE} DESC, c.name
      LIMIT $4`,
  },
  revenue_by_category: {
    about: "revenue for each product category, with its share of the total",
    limited: false,
    sql: `
      SELECT g.name AS category, ${REVENUE}::float8 AS revenue,
             round(100 * ${REVENUE} / sum(${REVENUE}) OVER (), 1)::float8 AS percent_of_total
      ${SALES}
      GROUP BY g.category_id, g.name
      ORDER BY ${REVENUE} DESC, g.name`,
  },
  revenue_by_city: {
    about: "revenue for each city, by where the customer is now",
    limited: false,
    sql: `
      SELECT c.city, count(DISTINCT c.customer_id)::int AS customers, ${REVENUE}::float8 AS revenue
      ${SALES}
      GROUP BY c.city
      ORDER BY ${REVENUE} DESC, c.city`,
  },
  average_order_value: {
    about: "the number of orders, the revenue and the average order",
    limited: false,
    sql: `
      SELECT count(DISTINCT o.order_id)::int AS orders,
             coalesce(${REVENUE}, 0)::float8 AS revenue,
             round(${REVENUE} / nullif(count(DISTINCT o.order_id), 0), 2)::float8 AS average_order
      ${SALES}`,
  },
  largest_orders: {
    about: "the biggest single orders",
    limited: true,
    sql: `
      SELECT o.order_no, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, c.name AS customer,
             count(*)::int AS lines, ${REVENUE}::float8 AS total
      ${SALES}
      GROUP BY o.order_id, o.order_no, o.order_date, c.name
      ORDER BY ${REVENUE} DESC, o.order_no
      LIMIT $4`,
  },
  repeat_customers: {
    about: "customers with two or more orders, and how many orders each made",
    limited: true,
    sql: `
      SELECT c.name AS customer, count(DISTINCT o.order_id)::int AS orders,
             to_char(min(o.order_date), 'YYYY-MM-DD') AS first_order,
             to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order
      ${SALES}
      GROUP BY c.customer_id, c.name
      HAVING count(DISTINCT o.order_id) >= 2
      ORDER BY count(DISTINCT o.order_id) DESC, c.name
      LIMIT $4`,
  },
  inactive_customers: {
    about: "customers who placed no order in the period, with their last order before it",
    limited: true,
    // This question is about orders that are NOT there, so it starts from the
    // customers instead of the sales.
    sql: `
      SELECT c.name AS customer, c.city, to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order_before
      FROM customers c
      LEFT JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id AND o.order_date < $2::date
      WHERE c.org_id = $1
        AND NOT EXISTS (
          SELECT 1 FROM orders x
          WHERE x.org_id = c.org_id AND x.customer_id = c.customer_id
            AND x.order_date BETWEEN $2::date AND $3::date)
      GROUP BY c.customer_id, c.name, c.city
      ORDER BY max(o.order_date) NULLS FIRST, c.name
      LIMIT $4`,
  },
  price_changes: {
    about: "products sold at more than one price, with the lowest and highest price paid and today's catalog price",
    limited: true,
    // Only possible because order_items keeps the price of the day.
    sql: `
      SELECT p.name AS product, min(i.unit_price)::float8 AS lowest_price_paid,
             max(i.unit_price)::float8 AS highest_price_paid, p.current_price::float8 AS catalog_price
      ${SALES}
      GROUP BY p.product_id, p.name, p.current_price
      HAVING count(DISTINCT i.unit_price) > 1
      ORDER BY p.name
      LIMIT $4`,
  },
} satisfies Record<string, Question>;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

export type AnswerRow = Record<string, string | number | null>;
export type Period = { from: string; to: string };

// The first and last day the company has orders for, or null if it has none.
export async function salesPeriod(query: Query, orgId: string): Promise<Period | null> {
  const [row] = await query<{ from: string | null; to: string | null }>(
    `SELECT to_char(min(order_date), 'YYYY-MM-DD') AS "from", to_char(max(order_date), 'YYYY-MM-DD') AS "to"
     FROM orders WHERE org_id = $1`,
    [orgId],
  );
  return row?.from && row.to ? { from: row.from, to: row.to } : null;
}

// Runs one question. Asks for one row more than the limit, to know whether the
// list was cut off.
export async function answerQuestion(query: Query, orgId: string, name: QuestionName, period: Period, limit: number) {
  const question: Question = QUESTIONS[name];
  const params: unknown[] = [orgId, period.from, period.to];
  if (question.limited) params.push(limit + 1);
  const rows = await query<AnswerRow>(question.sql, params);
  const moreRows = question.limited && rows.length > limit;
  return { rows: moreRows ? rows.slice(0, limit) : rows, moreRows };
}
