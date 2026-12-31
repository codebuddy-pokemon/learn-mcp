import { InputProblem, type Query } from "./db";

// The queries behind list_orders, get_order and create_order.
//
// Every query names the company twice, on purpose:
//   1. WHERE ... org_id = $1, with the company from the verified token, and
//   2. row-level security, which Postgres checks on every row anyway.
// If one of the two is ever missing, the other still keeps companies apart, and
// a test notices (test/query-check.test.ts and test/data-matrix.test.ts).

export type OrderFilters = {
  from?: string;
  to?: string;
  customer?: string;
  product?: string;
};

// Where the next page starts: the last order of this page. Orders are sorted by
// date, newest first, and then by order_id, so two orders on the same day
// still have a fixed place.
type Position = { date: string; id: string };

// ILIKE treats % and _ as wildcards. A user's text must match as plain text.
const plainText = (text: string | undefined) => (text === undefined ? null : text.replace(/[\\%_]/g, "\\$&"));

// The orders that match the filters, with each order's line count and total.
// $1 company, $2 from, $3 to, $4 customer, $5 product. NULL means "no filter".
const MATCHING = `
  SELECT o.order_id, o.order_no, o.order_date, c.name AS customer, c.city, t.lines, t.total
  FROM orders o
  JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS lines, sum(i.quantity * i.unit_price) AS total
    FROM order_items i
    WHERE i.org_id = o.org_id AND i.order_id = o.order_id
  ) t
  WHERE o.org_id = $1
    AND ($2::date IS NULL OR o.order_date >= $2::date)
    AND ($3::date IS NULL OR o.order_date <= $3::date)
    AND ($4::text IS NULL OR c.name ILIKE '%' || $4 || '%')
    AND ($5::text IS NULL OR EXISTS (
          SELECT 1 FROM order_items i
          JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
          WHERE i.org_id = o.org_id AND i.order_id = o.order_id AND p.name ILIKE '%' || $5 || '%'))`;

// One page. $6 and $7 are the last order of the previous page (NULL on the
// first page), $8 is the page size plus one, to know whether more follow.
// "Keyset" paging: it continues after a position instead of skipping N rows,
// so a page stays fast and no order is shown twice when a new one arrives.
export const LIST_ORDERS_SQL = `
  SELECT order_id::text AS "orderId", order_no AS "orderNo", to_char(order_date, 'YYYY-MM-DD') AS date,
         customer, city, lines, total::float8 AS total
  FROM (${MATCHING}) m
  WHERE $6::date IS NULL OR (m.order_date, m.order_id) < ($6::date, $7::bigint)
  ORDER BY m.order_date DESC, m.order_id DESC
  LIMIT $8`;

// The short summary of everything that matches, on every page.
export const MATCHING_TOTALS_SQL = `
  SELECT count(*)::int AS orders, coalesce(sum(total), 0)::float8 AS revenue
  FROM (${MATCHING}) m`;

export type OrderRow = { orderNo: string; date: string; customer: string; city: string; lines: number; total: number };

export async function listOrders(query: Query, orgId: string, filters: OrderFilters, limit: number, after: Position | null) {
  const params = [orgId, filters.from ?? null, filters.to ?? null, plainText(filters.customer), plainText(filters.product)];
  const rows = await query<OrderRow & { orderId: string }>(LIST_ORDERS_SQL, [...params, after?.date ?? null, after?.id ?? null, limit + 1]);
  const [matching] = await query<{ orders: number; revenue: number }>(MATCHING_TOTALS_SQL, params);

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    orders: page.map(({ orderId: _, ...row }) => row),
    matching: matching ?? { orders: 0, revenue: 0 },
    next: rows.length > limit && last ? { date: last.date, id: last.orderId } : null,
  };
}

// The cursor is the position, written so the model passes it back unchanged.
// It holds no company: even a cursor made up by hand only moves within the
// caller's own orders, because every query is scoped to the token's company.
export function encodeCursor(position: Position): string {
  return btoa(JSON.stringify(position)).replace(/=+$/, "");
}

export function decodeCursor(cursor: string): Position | null {
  try {
    const value: unknown = JSON.parse(atob(cursor));
    const { date, id } = value as Partial<Position>;
    if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) && typeof id === "string" && /^\d{1,18}$/.test(id)) {
      return { date, id };
    }
  } catch {
    // Not base64 or not JSON: the same answer as any other bad cursor.
  }
  return null;
}

// One order with its lines. $1 company, $2 order number.
export const GET_ORDER_SQL = `
  SELECT o.order_no AS "orderNo", to_char(o.order_date, 'YYYY-MM-DD') AS date, c.name AS customer, c.city,
         i.line_no AS line, p.name AS product, i.quantity, i.unit_price::float8 AS "unitPrice",
         (i.quantity * i.unit_price)::float8 AS "lineTotal"
  FROM orders o
  JOIN customers c   ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
  JOIN products p    ON p.org_id = i.org_id AND p.product_id = i.product_id
  WHERE o.org_id = $1 AND o.order_no = $2
  ORDER BY i.line_no`;

export type OrderLine = { line: number; product: string; quantity: number; unitPrice: number; lineTotal: number };
export type Order = { orderNo: string; date: string; customer: string; city: string; lines: OrderLine[]; total: number };

export async function getOrder(query: Query, orgId: string, orderNo: string): Promise<Order | null> {
  const rows = await query<Omit<Order, "lines" | "total"> & OrderLine>(GET_ORDER_SQL, [orgId, orderNo]);
  const first = rows[0];
  if (!first) return null;
  const lines = rows.map(({ line, product, quantity, unitPrice, lineTotal }) => ({ line, product, quantity, unitPrice, lineTotal }));
  const total = Math.round(lines.reduce((sum, l) => sum + l.lineTotal, 0) * 100) / 100;
  return { orderNo: first.orderNo, date: first.date, customer: first.customer, city: first.city, lines, total };
}

// The one answer for an order the caller can't see, whether it doesn't exist
// or belongs to another company. If the two answers differed, a user could
// learn which order numbers another company uses (book lesson 19.10).
export const orderNotFound = (orderNo: string) =>
  `There is no order ${orderNo} in your company. Check the number, or use list_orders to find the order by date or customer.`;

export type NewOrder = { customer: string; orderDate?: string; lines: { product: string; quantity: number }[] };

// The queries create_order runs, in this order, inside ONE transaction.
export const CREATE_ORDER_SQL = {
  // Two create_order calls for one company at the same moment would pick the
  // same next order number. This lock makes the second wait for the first.
  // It is released by itself when the transaction ends.
  lock: `SELECT pg_advisory_xact_lock(hashtextextended('orders:' || $1, 0))`,
  customer: `
    SELECT customer_id::text AS id, name FROM customers
    WHERE org_id = $1 AND (lower(name) = lower($2) OR lower(email) = lower($2))`,
  products: `
    SELECT product_id::text AS id, name FROM products
    WHERE org_id = $1 AND lower(name) = ANY($2::text[])`,
  // What a user may choose from, for a helpful error.
  customerNames: `SELECT name FROM customers WHERE org_id = $1 ORDER BY name LIMIT 40`,
  productNames: `SELECT name FROM products WHERE org_id = $1 ORDER BY name LIMIT 60`,
  // SO-1001, SO-1002 ...: one more than the highest number so far.
  nextNumber: `
    SELECT 'SO-' || (coalesce(max(substring(order_no FROM '^SO-([0-9]+)$')::int), 1000) + 1) AS "orderNo"
    FROM orders WHERE org_id = $1`,
  order: `
    INSERT INTO orders (org_id, order_no, customer_id, order_date)
    VALUES ($1, $2, $3, coalesce($4::date, current_date))
    RETURNING order_id::text AS id`,
  // unit_price is copied from the product's price now, inside the database. The
  // tool has no price input at all, so nobody can type a price (step 5's design).
  lines: `
    INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
    SELECT $1, $2, l.line_no, p.product_id, l.quantity, p.current_price
    FROM unnest($3::int[], $4::bigint[], $5::int[]) AS l(line_no, product_id, quantity)
    JOIN products p ON p.org_id = $1 AND p.product_id = l.product_id`,
};

export async function createOrder(query: Query, orgId: string, input: NewOrder): Promise<Order> {
  await query(CREATE_ORDER_SQL.lock, [orgId]);

  const customers = await query<{ id: string; name: string }>(CREATE_ORDER_SQL.customer, [orgId, input.customer]);
  if (customers.length === 0) {
    const names = (await query<{ name: string }>(CREATE_ORDER_SQL.customerNames, [orgId])).map((r) => r.name);
    throw new InputProblem(
      `There is no customer "${input.customer}" in your company, so nothing was saved. Use one of these names exactly, or ask the user which one they mean: ${names.join(", ") || "(no customers yet)"}.`,
    );
  }
  if (customers.length > 1) {
    throw new InputProblem(`More than one customer is called "${input.customer}", so nothing was saved. Ask the user for the customer's email address and call again with it.`);
  }
  const customer = customers[0]!;

  const wanted = [...new Set(input.lines.map((l) => l.product.toLowerCase()))];
  const found = await query<{ id: string; name: string }>(CREATE_ORDER_SQL.products, [orgId, wanted]);
  const idByName = new Map(found.map((p) => [p.name.toLowerCase(), p.id]));
  const missing = input.lines.map((l) => l.product).filter((name) => !idByName.has(name.toLowerCase()));
  if (missing.length > 0) {
    const names = (await query<{ name: string }>(CREATE_ORDER_SQL.productNames, [orgId])).map((r) => r.name);
    throw new InputProblem(
      `Your company doesn't sell ${missing.map((m) => `"${m}"`).join(", ")}, so nothing was saved: an order is saved with all its lines or not at all. Use the exact names from this list, or ask the user: ${names.join(", ")}.`,
    );
  }

  const [number] = await query<{ orderNo: string }>(CREATE_ORDER_SQL.nextNumber, [orgId]);
  const [order] = await query<{ id: string }>(CREATE_ORDER_SQL.order, [orgId, number!.orderNo, customer.id, input.orderDate ?? null]);
  await query(CREATE_ORDER_SQL.lines, [
    orgId,
    order!.id,
    input.lines.map((_, index) => index + 1),
    input.lines.map((l) => idByName.get(l.product.toLowerCase())),
    input.lines.map((l) => l.quantity),
  ]);

  // Read the order back from the database, so the answer shows what was really
  // saved, with the prices the database copied.
  const saved = await getOrder(query, orgId, number!.orderNo);
  if (!saved) throw new Error("The new order could not be read back.");
  return saved;
}
