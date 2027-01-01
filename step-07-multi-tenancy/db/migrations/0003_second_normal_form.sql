-- 0003: second normal form (2NF). The rule: every fact depends on the WHOLE key.
--
-- The key of staging.sales_1nf is the order and the line (inside one company).
-- What breaks the rule: order_date, customer_name, customer_email and
-- customer_city. The order number alone decides them. The line adds nothing, so
-- an order with three lines stores its date and customer three times.
--
-- The fix: facts about the order move to a table with one row per order. Facts
-- about the line (product, quantity, price) stay on the line.

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_no       text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_no)
);

-- DISTINCT keeps one copy of equal rows. If two lines of one order disagreed
-- about the date or the customer, two rows would remain, the primary key would
-- refuse the second, and we would hear about it.
INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_no, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

CREATE TABLE staging.order_lines_2nf (
  org_id       text NOT NULL,
  order_no     text NOT NULL,
  line_no      int  NOT NULL,
  product_name text NOT NULL,
  category     text NOT NULL,
  quantity     int  NOT NULL,
  unit_price   numeric(12,2) NOT NULL,
  PRIMARY KEY (org_id, order_no, line_no),
  FOREIGN KEY (org_id, order_no) REFERENCES staging.orders_2nf (org_id, order_no)
);

INSERT INTO staging.order_lines_2nf
SELECT org_id, order_no, line_no, product_name, category, quantity, unit_price
FROM staging.sales_1nf;

COMMENT ON TABLE staging.orders_2nf IS
  'Second normal form: facts about the order, once per order. The customer''s name and city still repeat on every order.';
COMMENT ON TABLE staging.order_lines_2nf IS
  'Second normal form: facts about one line of an order. The category still repeats for every sale of a product.';
