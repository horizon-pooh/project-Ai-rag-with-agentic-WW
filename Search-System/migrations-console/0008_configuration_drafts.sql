-- Up Migration
CREATE TABLE search_console.configuration_versions (
  id uuid PRIMARY KEY,
  number bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  kind text NOT NULL CHECK(kind IN ('baseline','validated')),
  settings jsonb NOT NULL CHECK(jsonb_typeof(settings)='object' AND pg_column_size(settings)<=512),
  base_version uuid REFERENCES search_console.configuration_versions(id),
  restored_from uuid REFERENCES search_console.configuration_versions(id),
  draft_id uuid,
  draft_revision integer CHECK(draft_revision>=1),
  actor_id uuid NOT NULL REFERENCES search_console.admin_users(id),
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(draft_id,draft_revision),
  CHECK((kind='baseline' AND base_version IS NULL AND restored_from IS NULL AND draft_id IS NULL AND draft_revision IS NULL)
     OR (kind='validated' AND base_version IS NOT NULL AND draft_id IS NOT NULL AND draft_revision IS NOT NULL))
);

CREATE TABLE search_console.configuration_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  active_version uuid NOT NULL REFERENCES search_console.configuration_versions(id),
  draft_id uuid,
  draft_revision integer CHECK(draft_revision>=1),
  draft_values jsonb CHECK(jsonb_typeof(draft_values)='object' AND pg_column_size(draft_values)<=512),
  restored_from uuid REFERENCES search_console.configuration_versions(id),
  validation jsonb CHECK(jsonb_typeof(validation)='object' AND pg_column_size(validation)<=2048),
  CHECK((draft_id IS NULL AND draft_revision IS NULL AND draft_values IS NULL AND restored_from IS NULL AND validation IS NULL)
    OR (draft_id IS NOT NULL AND draft_revision IS NOT NULL AND draft_values IS NOT NULL))
);
REVOKE ALL ON search_console.configuration_versions,search_console.configuration_state FROM PUBLIC;
GRANT SELECT ON search_console.configuration_versions,search_console.configuration_state TO search_console_api;
GRANT INSERT (id,kind,settings,base_version,restored_from,draft_id,draft_revision,actor_id,request_id)
  ON search_console.configuration_versions TO search_console_api;
GRANT INSERT (active_version),UPDATE (draft_id,draft_revision,draft_values,restored_from,validation)
  ON search_console.configuration_state TO search_console_api;

-- Down Migration
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM search_console.configuration_versions) THEN
    RAISE EXCEPTION 'Rollback would discard Console configuration history';
  END IF;
END $$;
DROP TABLE search_console.configuration_state,search_console.configuration_versions;
