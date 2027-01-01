-- 0006: which database a company uses, and each company's own settings
-- (book lessons 19.7 and 19.11). Applied to EVERY tenant database, so all of
-- them always have the same design. In a dedicated database, tenants stays empty.

-- 1. The router's table. The server may read it and never write it: only the
--    operator's script moves a company to a database of its own.
--    No line = the shared tier.
CREATE TABLE tenants (
  org_id           text PRIMARY KEY,
  tier             text NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  -- The NAME of a binding in cloudflare.config.ts, never a connection string.
  database_binding text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  -- The shared tier means the shared database, and enterprise means another one.
  CHECK ((tier = 'shared') = (database_binding = 'HYPERDRIVE'))
);
-- "Dedicated" is a promise: one database, one company.
CREATE UNIQUE INDEX one_company_per_dedicated_database ON tenants (database_binding) WHERE tier = 'enterprise';

-- 2. One line of settings per company.
CREATE TABLE company_settings (
  org_id                  text PRIMARY KEY,
  currency                text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month smallint NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(12, 2) NOT NULL CHECK (sales_threshold > 0),
  updated_by              text NOT NULL,
  updated_at              timestamptz NOT NULL DEFAULT now()
);

-- 3. The same guard as every other business table (migration 0005).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.tenants', 'public.company_settings'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY one_company ON %s FOR ALL
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', t);
  END LOOP;
END $$;

-- 4. Least privilege: read the route, read and save the settings, delete nothing.
REVOKE ALL ON public.tenants, public.company_settings FROM PUBLIC;
GRANT SELECT ON public.tenants TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON public.company_settings TO stockroom_app;
REVOKE TRUNCATE ON public.tenants, public.company_settings FROM CURRENT_USER;
