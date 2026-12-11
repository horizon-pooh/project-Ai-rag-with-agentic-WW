-- Up Migration
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid IN (
    'public.products'::regclass, 'public.product_search_documents'::regclass,
    'public.product_embeddings'::regclass, 'public.embedding_models'::regclass)
    AND (NOT relrowsecurity OR relowner<>(SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user))) THEN
    RAISE EXCEPTION 'Expected owner-owned product and embedding tables with RLS';
  END IF;
END $$;

-- Return only published product summaries and counts. Do not expose vectors or model settings.
CREATE FUNCTION catalog_search.product_readiness_v1(
  p_model text,p_config text,p_artifact text,p_dims integer,p_state text,p_after integer,p_limit integer
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
  IF p_state IS NULL OR p_state NOT IN ('document_missing','embedding_missing','stale','ready')
    OR p_after IS NULL OR p_after NOT BETWEEN 99999 AND 199999 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid product readiness page';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.embedding_models m
    WHERE m.id=p_model AND m.is_active AND m.provider='llama_cpp' AND m.distance_metric='cosine'
      AND m.dimensions=p_dims AND m.settings->>'configuration_hash'=p_config
      AND m.settings->>'artifact_sha256'=p_artifact
  ) THEN
    RETURN jsonb_build_object('model_status','model_unavailable','counts',NULL,'items','[]'::jsonb,'next_after',NULL);
  END IF;

  WITH classified AS MATERIALIZED (
    SELECT p.id AS article_id,p.name_th,p.name_en,p.category_id,
      CASE
        WHEN d.product_id IS NULL OR d.embedding_text IS NULL OR d.embedding_text !~ '[^[:space:]]' THEN 'document_missing'
        WHEN e.status='stale' OR (e.embedding IS NOT NULL AND
          (e.content_hash IS DISTINCT FROM d.content_hash OR e.template_version IS DISTINCT FROM d.template_version)) THEN 'stale'
        WHEN e.status='ready' AND extensions.vector_dims(e.embedding)=p_dims
          AND abs(extensions.vector_norm(e.embedding)-1)<=0.01 THEN 'ready'
        ELSE 'embedding_missing'
      END AS state
    FROM public.products p
    LEFT JOIN public.product_search_documents d ON d.product_id=p.id
    LEFT JOIN public.product_embeddings e ON e.product_id=p.id AND e.model_id=p_model
    WHERE p.status='published' AND p.id BETWEEN 100000 AND 199999
  ), counts AS (
    SELECT jsonb_build_object(
      'document_missing',count(*) FILTER (WHERE state='document_missing'),
      'embedding_missing',count(*) FILTER (WHERE state='embedding_missing'),
      'stale',count(*) FILTER (WHERE state='stale'),
      'ready',count(*) FILTER (WHERE state='ready')
    ) AS value FROM classified
  ), candidates AS (
    SELECT article_id,name_th,name_en,category_id FROM classified
    WHERE state=p_state AND article_id>p_after ORDER BY article_id LIMIT p_limit+1
  ), page AS (
    SELECT * FROM candidates ORDER BY article_id LIMIT p_limit
  )
  SELECT jsonb_build_object('model_status','configured','counts',counts.value,
    'items',coalesce((SELECT jsonb_agg(to_jsonb(page) ORDER BY article_id) FROM page),'[]'::jsonb),
    'next_after',CASE WHEN (SELECT count(*) FROM candidates)>p_limit THEN (SELECT max(article_id) FROM page) END)
  INTO result FROM counts;
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION catalog_search.product_readiness_v1(text,text,text,integer,text,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog_search.product_readiness_v1(text,text,text,integer,text,integer,integer) TO catalog_search_reader;

-- Down Migration
DROP FUNCTION catalog_search.product_readiness_v1(text,text,text,integer,text,integer,integer);
