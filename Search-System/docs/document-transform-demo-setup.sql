-- Run as the catalog owner on the disposable demo database only.
-- Provision search_document_transform with membership in catalog_search_reader first.
BEGIN;

DO $$ BEGIN
  IF current_database() <> 'supabase_db_product' OR NOT EXISTS (
    SELECT 1 FROM pg_class WHERE oid = 'public.product_search_documents'::regclass AND relrowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger t JOIN pg_proc f ON f.oid=t.tgfoid
    WHERE t.tgrelid='public.product_search_documents'::regclass
      AND t.tgfoid='public.invalidate_embedding()'::regprocedure
      AND t.tgenabled IN ('O','A') AND f.prosecdef
  ) THEN
    RAISE EXCEPTION 'Expected a demo catalog with RLS and the embedding invalidation trigger';
  END IF;
END $$;

GRANT INSERT (product_id,keyword_text,embedding_text,content_hash,template_version),
  UPDATE (keyword_text,embedding_text,content_hash,template_version)
  ON public.product_search_documents TO search_document_transform;

CREATE POLICY demo_transform_insert ON public.product_search_documents FOR INSERT
  TO search_document_transform WITH CHECK (true);
CREATE POLICY demo_transform_update ON public.product_search_documents FOR UPDATE
  TO search_document_transform USING (true) WITH CHECK (true);
CREATE POLICY demo_transform_mock_guard ON public.product_search_documents AS RESTRICTIVE
  TO search_document_transform USING (EXISTS (
    SELECT 1 FROM public.products p WHERE p.id=product_id AND p.status='published' AND p.is_mock
  )) WITH CHECK (EXISTS (
    SELECT 1 FROM public.products p WHERE p.id=product_id AND p.status='published' AND p.is_mock
  ));

COMMIT;
