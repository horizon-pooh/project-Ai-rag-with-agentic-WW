-- Up Migration
CREATE TABLE catalog_search.administrator_aliases (
  id uuid PRIMARY KEY,
  category_id text NOT NULL REFERENCES public.categories(id),
  attribute_id text REFERENCES public.attribute_definitions(id),
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 120),
  normalized text GENERATED ALWAYS AS (catalog_search.normalize_label(label)) STORED
    CHECK (normalized <> '' AND normalized !~ '^[a-z]{2}[0-9]{4}$'),
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK(version>=1),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX active_category_alias ON catalog_search.administrator_aliases(normalized)
  WHERE active AND attribute_id IS NULL;
CREATE UNIQUE INDEX active_attribute_alias ON catalog_search.administrator_aliases(category_id,normalized)
  WHERE active AND attribute_id IS NOT NULL;
CREATE INDEX alias_target_page ON catalog_search.administrator_aliases(category_id,attribute_id,id);

CREATE TABLE catalog_search.administrator_alias_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  alias_id uuid NOT NULL REFERENCES catalog_search.administrator_aliases(id),
  operation text NOT NULL CHECK(operation IN ('create','edit','deactivate')),
  version integer NOT NULL CHECK(version>=1),
  previous_label text,
  label text NOT NULL,
  actor_id uuid NOT NULL,
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(alias_id,version)
);
REVOKE ALL ON catalog_search.administrator_aliases,catalog_search.administrator_alias_events FROM PUBLIC;
GRANT SELECT (id,category_id,attribute_id,label,normalized,active)
  ON catalog_search.administrator_aliases TO catalog_search_reader;

-- Keep source/legacy arrays unchanged; the merged metadata is read-only for Search.
CREATE VIEW catalog_search.effective_category_labels WITH(security_invoker=true) AS
SELECT c.category_id,c.parent_id,c.level,c.name_th,c.name_en,
  c.aliases||ARRAY(SELECT a.label FROM catalog_search.administrator_aliases a
    WHERE a.active AND a.category_id=c.category_id AND a.attribute_id IS NULL ORDER BY a.label COLLATE "C") AS aliases
FROM public.category_search_catalog c;

CREATE VIEW catalog_search.effective_attribute_labels WITH(security_invoker=true) AS
SELECT d.category_id,d.attribute_id,d.code,d.name_th,d.data_type,d.unit_code,d.unit_label,
  d.is_required,d.is_filterable,d.min_value,d.max_value,d.display_order,
  d.aliases||ARRAY(SELECT a.label FROM catalog_search.administrator_aliases a
    WHERE a.active AND a.category_id=d.category_id AND a.attribute_id=d.attribute_id ORDER BY a.label COLLATE "C") AS aliases
FROM public.category_attribute_search_catalog d;

GRANT SELECT ON catalog_search.effective_category_labels,catalog_search.effective_attribute_labels TO catalog_search_reader;

-- Retain the previous implementations for rollback. Active paths keep their existing signatures.
ALTER FUNCTION catalog_search.category_candidates(text,integer) RENAME TO category_candidates_before_admin_aliases;
ALTER FUNCTION catalog_search.category_label_matches(text) RENAME TO category_label_matches_before_admin_aliases;
ALTER FUNCTION catalog_search.attribute_label_matches(text,text) RENAME TO attribute_label_matches_before_admin_aliases;
ALTER FUNCTION catalog_search.metadata_version() RENAME TO metadata_version_before_admin_aliases;

CREATE FUNCTION catalog_search.metadata_version() RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  WITH active_labels AS (
    SELECT jsonb_agg(jsonb_build_array(category_id,attribute_id,label) ORDER BY category_id,attribute_id,label COLLATE "C") AS labels
    FROM catalog_search.administrator_aliases WHERE active
  )
  SELECT CASE WHEN labels IS NULL THEN catalog_search.metadata_version_before_admin_aliases()
    ELSE encode(sha256(convert_to(catalog_search.metadata_version_before_admin_aliases()||labels::text,'UTF8')),'hex') END
  FROM active_labels;
$$;

CREATE FUNCTION catalog_search.category_candidates(p_query text,p_limit integer DEFAULT 8)
RETURNS TABLE(category_id text,parent_id text,level integer,name_th text,name_en text,
  matched_label text,match_source text,match_kind text,score real,total_candidates integer)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE q text:=catalog_search.normalize_label(p_query);
BEGIN
  IF q IS NULL OR q='' OR char_length(p_query)>200 OR p_limit IS NULL OR p_limit<1 OR p_limit>10
      OR q ~ '^[a-z]{2}[0-9]{4}$' THEN
    RETURN QUERY SELECT * FROM catalog_search.category_candidates_before_admin_aliases(p_query,p_limit);
    RETURN;
  END IF;
  RETURN QUERY
  WITH labels AS MATERIALIZED (
    SELECT c.category_id,c.parent_id,c.level::integer,c.name_th,c.name_en,l.label,l.source,l.priority,
      catalog_search.normalize_label(l.label) norm
    FROM catalog_search.effective_category_labels c CROSS JOIN LATERAL (
      SELECT c.category_id AS label,'id'::text AS source,0 AS priority
      UNION ALL SELECT c.name_th,'name',1
      UNION ALL SELECT c.name_en,'name',1
      UNION ALL SELECT a,'alias',2 FROM unnest(c.aliases) a
    ) l WHERE l.label IS NOT NULL AND btrim(l.label)<>''
  ), scored AS (
    SELECT l.*,CASE WHEN l.norm=q THEN 1::real ELSE extensions.similarity(q,l.norm) END AS similarity,
      l.norm=q AS exact FROM labels l
  ), eligible AS (
    SELECT s.* FROM scored s WHERE s.exact OR (
      NOT EXISTS(SELECT 1 FROM scored x WHERE x.exact)
      AND char_length(q)>=3 AND s.source<>'id' AND s.similarity>=0.35::real)
  ), deduplicated AS (
    SELECT DISTINCT ON(e.category_id) e.* FROM eligible e
    ORDER BY e.category_id,e.exact DESC,e.similarity DESC,e.priority,e.label COLLATE "C"
  )
  SELECT d.category_id,d.parent_id,d.level,d.name_th,d.name_en,d.label,d.source,
    CASE WHEN d.exact THEN 'exact' ELSE 'similar' END,d.similarity,count(*) OVER()::integer
  FROM deduplicated d ORDER BY d.exact DESC,d.similarity DESC,d.category_id LIMIT p_limit;
END $$;

CREATE FUNCTION catalog_search.category_label_matches(p_query text)
RETURNS TABLE(category_id text,parent_id text,level integer,name_th text,name_en text,aliases text[],match_source text)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE q text := catalog_search.normalize_label(p_query);
BEGIN
  IF q IS NULL OR q='' OR char_length(p_query)>200 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid metadata label query';
  END IF;
  RETURN QUERY
  SELECT c.category_id,c.parent_id,c.level::integer,c.name_th,c.name_en,c.aliases,
    CASE WHEN catalog_search.normalize_label(c.category_id)=q THEN 'id'
      WHEN q IN (catalog_search.normalize_label(c.name_th),catalog_search.normalize_label(c.name_en)) THEN 'name'
      ELSE 'alias' END
  FROM catalog_search.effective_category_labels c
  WHERE EXISTS(SELECT 1 FROM unnest(ARRAY[c.category_id,c.name_th,c.name_en]||c.aliases) l(label)
    WHERE catalog_search.normalize_label(l.label)=q)
  ORDER BY c.category_id;
END $$;

CREATE FUNCTION catalog_search.attribute_label_matches(p_category_id text,p_query text)
RETURNS TABLE(category_id text,attribute_id text,code text,name_th text,aliases text[],data_type text,
  unit_code text,unit_label text,is_required boolean,is_filterable boolean,
  min_value numeric,max_value numeric,display_order smallint,match_source text)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE q text := catalog_search.normalize_label(p_query);
BEGIN
  IF p_category_id IS NULL OR p_category_id !~ '^[A-Z]{2}[0-9]{4}$' OR q IS NULL OR q=''
      OR char_length(p_query)>200 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid category or metadata label query';
  END IF;
  RETURN QUERY
  SELECT a.category_id,a.attribute_id,a.code,a.name_th,a.aliases,a.data_type,a.unit_code,a.unit_label,
    a.is_required,a.is_filterable,a.min_value,a.max_value,a.display_order,
    CASE WHEN catalog_search.normalize_label(a.attribute_id)=q THEN 'id'
      WHEN q IN (catalog_search.normalize_label(a.code),catalog_search.normalize_label(a.name_th)) THEN 'name'
      ELSE 'alias' END
  FROM catalog_search.effective_attribute_labels a
  WHERE a.category_id=p_category_id AND EXISTS(
    SELECT 1 FROM unnest(ARRAY[a.attribute_id,a.code,a.name_th]||a.aliases) l(label)
    WHERE catalog_search.normalize_label(l.label)=q)
  ORDER BY a.display_order,a.attribute_id;
END $$;

REVOKE ALL ON FUNCTION catalog_search.category_candidates(text,integer),
  catalog_search.category_label_matches(text),catalog_search.attribute_label_matches(text,text),catalog_search.metadata_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog_search.category_candidates(text,integer),
  catalog_search.category_label_matches(text),catalog_search.attribute_label_matches(text,text),catalog_search.metadata_version() TO catalog_search_reader;

-- Down Migration
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM catalog_search.administrator_aliases) THEN
    RAISE EXCEPTION 'Rollback would discard administrator aliases and audit history';
  END IF;
END $$;
DROP FUNCTION catalog_search.attribute_label_matches(text,text),catalog_search.category_label_matches(text),
  catalog_search.category_candidates(text,integer),catalog_search.metadata_version();
ALTER FUNCTION catalog_search.attribute_label_matches_before_admin_aliases(text,text) RENAME TO attribute_label_matches;
ALTER FUNCTION catalog_search.category_label_matches_before_admin_aliases(text) RENAME TO category_label_matches;
ALTER FUNCTION catalog_search.category_candidates_before_admin_aliases(text,integer) RENAME TO category_candidates;
ALTER FUNCTION catalog_search.metadata_version_before_admin_aliases() RENAME TO metadata_version;
DROP VIEW catalog_search.effective_attribute_labels,catalog_search.effective_category_labels;
DROP TABLE catalog_search.administrator_alias_events,catalog_search.administrator_aliases;
