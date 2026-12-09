-- Run as catalog owner on the disposable demo database after migration 0012.
-- The search_alias_admin login must already inherit catalog_search_reader.
BEGIN;
GRANT SELECT ON catalog_search.administrator_aliases,catalog_search.administrator_alias_events TO search_alias_admin;
GRANT INSERT (id,category_id,attribute_id,label),UPDATE (label,active,version,updated_at)
  ON catalog_search.administrator_aliases TO search_alias_admin;
GRANT INSERT (alias_id,operation,version,previous_label,label,actor_id,request_id)
  ON catalog_search.administrator_alias_events TO search_alias_admin;
COMMIT;
