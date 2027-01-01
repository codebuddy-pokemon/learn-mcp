-- 0005: row-level security and a least-privilege role for the server
-- (book lessons 19.8, 19.9 and 19.10).
--
-- Until now, every query kept companies apart with its own WHERE org_id = $1.
-- One forgotten line would show one company another company's rows. From here
-- on, Postgres itself checks the company on every row, as a second lock.

-- 1. The server's own role. The Worker logs in as stockroom_app, never as the
--    owner. It is made here, in SQL, and not in the Neon console: a role made in
--    the console joins neon_superuser and gets BYPASSRLS, which skips every
--    policy. NOLOGIN for now: scripts/connector-role.ts gives it a password on
--    each branch, so no password is ever written in a committed file.
CREATE ROLE stockroom_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;

-- 2. Every table that holds a company's rows: the five tables of the design and
--    the staging copies of the spreadsheet. Each has org_id.
--
--    ENABLE turns the policies on. FORCE applies them to the table's owner too,
--    so no role we log in as can skip them by accident.
--
--    The policy is for all roles. USING decides which rows a query can see,
--    change or delete. WITH CHECK decides which rows it may write. Both read the
--    company that forTenant (src/db.ts) set for this one transaction. When no
--    company is set, current_setting(..., true) gives NULL, org_id = NULL is
--    never true, and the query sees nothing: it fails closed.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'public.customers', 'public.categories', 'public.products', 'public.orders', 'public.order_items',
    'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf', 'staging.order_lines_2nf'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY one_company ON %s FOR ALL
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', t);
  END LOOP;
END $$;

-- 3. What the server may do, and nothing more (least privilege).
--    Start from nothing: PUBLIC means every role, so take its rights away first.
REVOKE ALL ON ALL TABLES IN SCHEMA public, staging FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

GRANT USAGE ON SCHEMA public, staging TO stockroom_app;
-- Read the design, and the old spreadsheet for compare_designs.
GRANT SELECT ON public.customers, public.categories, public.products, public.orders, public.order_items TO stockroom_app;
GRANT SELECT ON staging.flat_sales TO stockroom_app;
-- create_order adds an order and its lines. Nothing may be changed or deleted.
GRANT INSERT ON public.orders, public.order_items TO stockroom_app;
-- No right on schema_migrations, no CREATE on any schema, so the role can't
-- change the design. No TRUNCATE, because row-level security doesn't apply to
-- TRUNCATE: it empties a table for every company at once.

-- 4. The owner may not TRUNCATE either. The migrations and scripts run as the
--    owner, so one careless line there could empty every company's data.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM CURRENT_USER;
