-- Up Migration
-- The catalog reader may inspect bounded results, never read embedding tables directly.
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_class WHERE oid IN (
    'public.embedding_models'::regclass,'public.product_embeddings'::regclass,
    'public.category_embeddings'::regclass,'public.category_search_documents'::regclass)
    AND (NOT relrowsecurity OR relowner<>(SELECT oid FROM pg_roles WHERE rolname=current_user))) THEN
    RAISE EXCEPTION 'Expected owner-owned embedding tables with RLS';
  END IF;
END $$;

CREATE FUNCTION catalog_search.inspect_category_document_v1(p_id text)
RETURNS TABLE(embedding_text text,document_hash text,template_version text,updated_at timestamptz,truncated boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT left(d.embedding_text,16000),d.source_hash,d.template_version,d.updated_at,char_length(d.embedding_text)>16000
  FROM public.category_search_documents d JOIN public.categories c ON c.id=d.category_id
  WHERE c.id=p_id AND p_id ~ '^[A-Z]{2}[0-9]{4}$'
$$;

CREATE FUNCTION catalog_search.inspect_embedding_v1(p_kind text,p_id text,p_model text,p_config text,p_artifact text,p_dims integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  WITH entity AS (
    SELECT p.id::text AS id,d.content_hash AS document_hash,d.template_version,
      e.status,e.content_hash AS vector_hash,e.template_version AS vector_template,
      extensions.vector_dims(e.embedding) AS vector_dimensions,extensions.vector_norm(e.embedding) AS vector_norm,e.embedded_at
    FROM public.products p LEFT JOIN public.product_search_documents d ON d.product_id=p.id
    LEFT JOIN public.product_embeddings e ON e.product_id=p.id AND e.model_id=p_model
    WHERE p_kind='product' AND p.status='published' AND p.id=CASE WHEN p_id ~ '^1[0-9]{5}$' THEN p_id::integer END
    UNION ALL
    SELECT c.id,d.source_hash,d.template_version,e.status,e.document_hash,e.template_version,
      extensions.vector_dims(e.embedding),extensions.vector_norm(e.embedding),e.embedded_at
    FROM public.categories c LEFT JOIN public.category_search_documents d ON d.category_id=c.id
    LEFT JOIN public.category_embeddings e ON e.category_id=c.id AND e.model_id=p_model
    WHERE p_kind='category' AND c.id=p_id AND p_id ~ '^[A-Z]{2}[0-9]{4}$'
  ),
  model AS (
    SELECT m.id,m.model_name,m.dimensions,m.is_active AND m.provider='llama_cpp' AND m.distance_metric='cosine'
      AND m.dimensions=p_dims
      AND coalesce(m.settings->>'configuration_hash'=p_config AND m.settings->>'artifact_sha256'=p_artifact,false) AS matches
    FROM public.embedding_models m
    WHERE m.id=p_model AND p_model ~ '^EM[0-9]{4}$' AND p_config ~ '^[0-9a-f]{64}$' AND p_artifact ~ '^[0-9a-f]{64}$'
      AND p_dims>0
  )
  SELECT jsonb_build_object(
    'status',CASE
      WHEN p_model IS NULL THEN 'not_configured'
      WHEN m.id IS NULL OR NOT m.matches THEN 'model_unavailable'
      WHEN e.document_hash IS NULL THEN 'document_missing'
      WHEN e.status IS NULL THEN 'missing'
      WHEN e.vector_hash IS DISTINCT FROM e.document_hash OR e.vector_template IS DISTINCT FROM e.template_version THEN 'stale'
      WHEN e.status='ready' THEN CASE WHEN e.vector_dimensions=m.dimensions AND abs(e.vector_norm-1)<=0.01
        THEN 'fresh' ELSE 'stale' END
      ELSE e.status END,
    'model_name',m.model_name,'registered_dimensions',m.dimensions,'profile_matches',coalesce(m.matches,false),
    'document_hash',e.document_hash,'template_version',e.template_version,
    'stored_hash',e.vector_hash,'stored_template_version',e.vector_template,
    'stored_status',e.status,'stored_dimensions',e.vector_dimensions,'embedded_at',e.embedded_at
  )
  FROM entity e LEFT JOIN model m ON true
$$;

REVOKE ALL ON FUNCTION catalog_search.inspect_category_document_v1(text),
  catalog_search.inspect_embedding_v1(text,text,text,text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog_search.inspect_category_document_v1(text),
  catalog_search.inspect_embedding_v1(text,text,text,text,text,integer) TO catalog_search_reader;

-- Down Migration
DROP FUNCTION catalog_search.inspect_embedding_v1(text,text,text,text,text,integer);
DROP FUNCTION catalog_search.inspect_category_document_v1(text);
