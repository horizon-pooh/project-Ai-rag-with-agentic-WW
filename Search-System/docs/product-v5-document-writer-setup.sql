-- Run as a PostgreSQL administrator connected to supabase_db_product.
-- Set the role password interactively after setup. This script does not write catalog rows.
BEGIN;
DO $$
BEGIN
  IF current_database()<>'supabase_db_product'
     OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.product_search_documents'::regclass AND relrowsecurity)
     OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid=to_regclass('dataset_admin.product_search_terms') AND relrowsecurity)
     OR NOT EXISTS (
       SELECT 1 FROM pg_trigger t JOIN pg_proc f ON f.oid=t.tgfoid
       WHERE t.tgrelid='public.product_search_documents'::regclass
         AND t.tgfoid='public.invalidate_embedding()'::regprocedure
         AND t.tgenabled IN ('O','A') AND f.prosecdef
     ) THEN
    RAISE EXCEPTION 'Expected catalog RLS and the embedding invalidation trigger';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='search_document_transform') THEN
    CREATE ROLE search_document_transform LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles r
    WHERE r.rolname='search_document_transform' AND
      (NOT r.rolcanlogin OR NOT r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication
       OR has_schema_privilege(r.oid,'public','CREATE')
       OR EXISTS (SELECT 1 FROM pg_roles parent WHERE parent.oid<>r.oid
          AND parent.rolname<>'catalog_search_reader' AND pg_has_role(r.oid,parent.oid,'MEMBER')))
  ) OR EXISTS (
    SELECT 1 FROM pg_policy WHERE polrelid='public.product_search_documents'::regclass
      AND polname IN ('demo_transform_insert','demo_transform_update','demo_transform_mock_guard')
  ) THEN
    RAISE EXCEPTION 'Unexpected writer privileges or demo policies';
  END IF;
END
$$;

GRANT CONNECT ON DATABASE supabase_db_product TO search_document_transform;
GRANT catalog_search_reader TO search_document_transform;
GRANT USAGE ON SCHEMA dataset_admin TO search_document_transform;
GRANT SELECT (id,product_id,term) ON dataset_admin.product_search_terms TO search_document_transform;
GRANT INSERT (product_id,keyword_text,embedding_text,content_hash,template_version),
  UPDATE (keyword_text,embedding_text,content_hash,template_version)
  ON public.product_search_documents TO search_document_transform;

DROP POLICY IF EXISTS project_document_terms_read ON dataset_admin.product_search_terms;
CREATE POLICY project_document_terms_read ON dataset_admin.product_search_terms FOR SELECT TO search_document_transform
  USING (EXISTS (SELECT 1 FROM public.products p WHERE p.id=product_id AND p.status='published'));
DROP POLICY IF EXISTS project_document_terms_guard ON dataset_admin.product_search_terms;
CREATE POLICY project_document_terms_guard ON dataset_admin.product_search_terms AS RESTRICTIVE FOR SELECT TO search_document_transform
  USING (EXISTS (SELECT 1 FROM public.products p WHERE p.id=product_id AND p.status='published'));

DROP POLICY IF EXISTS project_document_insert ON public.product_search_documents;
CREATE POLICY project_document_insert ON public.product_search_documents FOR INSERT TO search_document_transform
  WITH CHECK (template_version='product-v5-project-models' AND product_id BETWEEN 100000 AND 199999
    AND EXISTS (SELECT 1 FROM public.products p WHERE p.id=product_id AND p.status='published'));

DROP POLICY IF EXISTS project_document_update ON public.product_search_documents;
CREATE POLICY project_document_update ON public.product_search_documents FOR UPDATE TO search_document_transform
  USING (template_version='catalog6045-20261009-v1' AND product_id BETWEEN 100000 AND 199999
    AND EXISTS (SELECT 1 FROM public.products p WHERE p.id=product_id AND p.status='published'))
  WITH CHECK (template_version='product-v5-project-models' AND product_id BETWEEN 100000 AND 199999
    AND EXISTS (SELECT 1 FROM public.products p WHERE p.id=product_id AND p.status='published'));

CREATE TABLE IF NOT EXISTS catalog_search.document_transform_receipts (
  request_id uuid PRIMARY KEY,
  run_id uuid NOT NULL,
  changed integer NOT NULL CHECK (changed BETWEEN 1 AND 10),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON catalog_search.document_transform_receipts FROM PUBLIC;
GRANT USAGE ON SCHEMA catalog_search TO search_document_transform;
GRANT SELECT, INSERT (request_id,run_id,changed) ON catalog_search.document_transform_receipts TO search_document_transform;
COMMIT;
