-- Run as the catalog owner on the disposable demo database only.
-- Provision the separate search_price_sync login before running this file.
BEGIN;

DO $$ BEGIN
  IF current_database() <> 'supabase_db_product' OR NOT EXISTS (
    SELECT 1 FROM pg_class WHERE oid = 'public.products'::regclass AND relrowsecurity
  ) THEN
    RAISE EXCEPTION 'Expected a demo catalog with products row-level security';
  END IF;
END $$;

CREATE SCHEMA catalog_price_sync;
REVOKE ALL ON SCHEMA catalog_price_sync FROM PUBLIC;
GRANT USAGE ON SCHEMA catalog_price_sync, public TO search_price_sync;

CREATE TABLE catalog_price_sync.applied_previews (
  id uuid PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON catalog_price_sync.applied_previews FROM PUBLIC;
GRANT SELECT (id), INSERT (id) ON catalog_price_sync.applied_previews TO search_price_sync;

GRANT SELECT (id, category_id, price, currency, status, is_mock), UPDATE (price)
  ON public.products TO search_price_sync;

CREATE POLICY demo_price_sync_read ON public.products FOR SELECT TO search_price_sync
  USING (status = 'published' AND is_mock AND currency = 'THB');
CREATE POLICY demo_price_sync_update ON public.products FOR UPDATE TO search_price_sync
  USING (status = 'published' AND is_mock AND currency = 'THB')
  WITH CHECK (status = 'published' AND is_mock AND currency = 'THB' AND price >= 0);

COMMIT;
