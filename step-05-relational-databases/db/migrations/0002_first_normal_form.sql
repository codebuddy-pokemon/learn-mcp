-- 0002: first normal form (1NF). The rule: one value per cell.
--
-- What breaks it in staging.flat_sales: product_name, category, quantity and
-- unit_price. Some cells hold a list, such as 'Black Tea 475g; Dish Soap 750ml'.
-- SQL can't add up '2; 5', so those sales vanish from every total.
--
-- The fix: one row per product. With one value per cell, quantity and price can
-- be real numbers. numeric(12,2) keeps money exact, which double precision
-- does not.

CREATE TABLE staging.sales_1nf (
  org_id         text NOT NULL,
  order_no       text NOT NULL,
  line_no        int  NOT NULL,  -- 1, 2, 3 ... inside one order
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  product_name   text NOT NULL,
  category       text NOT NULL,
  quantity       int  NOT NULL,
  unit_price     numeric(12,2) NOT NULL,
  -- The key is the order AND the line. The product can't be part of it,
  -- because one order may hold the same product on two lines (see SO-1067).
  PRIMARY KEY (org_id, order_no, line_no)
);

-- string_to_array cuts a cell at each ';'. unnest turns the four lists into
-- rows side by side: the 1st product with the 1st quantity, and so on. If the
-- lists have different lengths, the gap is NULL, a NOT NULL column refuses it,
-- and the whole migration stops instead of guessing.
INSERT INTO staging.sales_1nf
SELECT f.org_id,
       f.order_no,
       row_number() OVER (PARTITION BY f.org_id, f.order_no ORDER BY f.row_no, cell.position) AS line_no,
       f.order_date, f.customer_name, f.customer_email, f.customer_city,
       trim(cell.product_name),
       trim(cell.category),
       trim(cell.quantity)::int,
       trim(cell.unit_price)::numeric(12,2)
FROM staging.flat_sales f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, ';'),
  string_to_array(f.category, ';'),
  string_to_array(f.quantity, ';'),
  string_to_array(f.unit_price, ';')
) WITH ORDINALITY AS cell(product_name, category, quantity, unit_price, position);

COMMENT ON TABLE staging.sales_1nf IS
  'First normal form: one value per cell, so one row per product on an order. Customer and product facts are still repeated.';
