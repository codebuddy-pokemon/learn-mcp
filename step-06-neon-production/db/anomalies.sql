-- Three things that go wrong in the flat spreadsheet. Run on the dev branch with
--   npm run db:explore
-- Everything here is undone at the end, so nothing changes. Predict each answer
-- before you read it.

-- UPDATE ANOMALY, part 1. How many rows hold Clifton Mart's city, and what do they say?
SELECT customer_city, count(*) AS rows_with_this_city
FROM staging.flat_sales
WHERE org_id = 'demo' AND customer_email = 'orders@cliftonmart.example'
GROUP BY customer_city;

-- UPDATE ANOMALY, part 2. Someone corrects the city on one order and stops there.
UPDATE staging.flat_sales SET customer_city = 'Hyderabad'
WHERE org_id = 'demo' AND customer_email = 'orders@cliftonmart.example'
  AND order_no = (SELECT max(order_no) FROM staging.flat_sales
                  WHERE org_id = 'demo' AND customer_email = 'orders@cliftonmart.example');

-- Where is Clifton Mart now? The sheet gives several answers.
SELECT customer_city, count(*) AS rows_with_this_city
FROM staging.flat_sales
WHERE org_id = 'demo' AND customer_email = 'orders@cliftonmart.example'
GROUP BY customer_city;

-- INSERT ANOMALY. We will start selling honey, but nobody has bought it yet. The
-- database refuses: a row here is a sale, so a product can't exist without one.
INSERT INTO staging.flat_sales (org_id, row_no, product_name, category, unit_price)
VALUES ('demo', 9001, 'Sidr Honey 500g', 'Honey', '2400.00');

-- DELETE ANOMALY, part 1. Which products appear on one row only?
SELECT product_name, min(order_no) AS order_no, count(*) AS rows_in_sheet
FROM staging.flat_sales
WHERE org_id = 'demo' AND product_name NOT LIKE '%;%'
GROUP BY product_name
HAVING count(*) = 1;

-- DELETE ANOMALY, part 2. The customer cancels that order, so we delete it.
DELETE FROM staging.flat_sales
WHERE org_id = 'demo'
  AND order_no = (SELECT order_no FROM staging.flat_sales WHERE org_id = 'demo' AND product_name = 'Saffron 1g');

-- Do we still know that we sell saffron, and who Hyderabad Mini Mart is?
SELECT count(*) FILTER (WHERE product_name = 'Saffron 1g')             AS saffron_rows,
       count(*) FILTER (WHERE customer_name = 'Hyderabad Mini Mart')   AS hyderabad_mini_mart_rows
FROM staging.flat_sales
WHERE org_id = 'demo';
