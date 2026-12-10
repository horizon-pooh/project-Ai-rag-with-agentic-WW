-- Up Migration
CREATE TABLE search_console.configuration_activations (
  id uuid PRIMARY KEY,
  version_id uuid NOT NULL REFERENCES search_console.configuration_versions(id),
  mode text NOT NULL CHECK (mode IN ('runtime_rebuild','controlled_restart')),
  requested_by uuid NOT NULL REFERENCES search_console.admin_users(id),
  request_id uuid NOT NULL,
  requesting_api uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  api_instance uuid,
  api_ack_at timestamptz,
  worker_ack_at timestamptz,
  completed_at timestamptz,
  CHECK ((api_instance IS NULL) = (api_ack_at IS NULL)),
  CHECK (completed_at IS NULL OR (api_ack_at IS NOT NULL AND worker_ack_at IS NOT NULL))
);
CREATE UNIQUE INDEX one_pending_activation ON search_console.configuration_activations ((true)) WHERE completed_at IS NULL;
ALTER TABLE search_console.jobs ADD COLUMN configuration_version uuid REFERENCES search_console.configuration_versions(id);
REVOKE ALL ON search_console.configuration_activations FROM PUBLIC;
GRANT SELECT ON search_console.configuration_activations TO search_console_api;
GRANT INSERT (id,version_id,mode,requested_by,request_id,requesting_api),
  UPDATE (api_instance,api_ack_at,completed_at) ON search_console.configuration_activations TO search_console_api;
GRANT UPDATE (active_version) ON search_console.configuration_state TO search_console_api;
GRANT SELECT (id,completed_at,worker_ack_at),UPDATE (worker_ack_at)
  ON search_console.configuration_activations TO search_console_worker;
GRANT SELECT (configuration_version),INSERT (configuration_version) ON search_console.jobs TO search_console_api;
GRANT SELECT (configuration_version) ON search_console.jobs TO search_console_worker;

-- Down Migration
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM search_console.configuration_activations)
     OR EXISTS (SELECT 1 FROM search_console.jobs WHERE configuration_version IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback would discard Console activation history';
  END IF;
END $$;
ALTER TABLE search_console.jobs DROP COLUMN configuration_version;
REVOKE UPDATE (active_version) ON search_console.configuration_state FROM search_console_api;
DROP TABLE search_console.configuration_activations;
