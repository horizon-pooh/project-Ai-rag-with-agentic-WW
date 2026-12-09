-- Up Migration
GRANT USAGE ON SCHEMA search_console TO search_console_worker;

CREATE TABLE search_console.jobs (
  id uuid PRIMARY KEY,
  number bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  owner_id uuid NOT NULL REFERENCES search_console.admin_users(id),
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{1,80}$'),
  kind text NOT NULL CHECK (kind ~ '^[a-z][a-z_]{0,39}$'),
  scope text NOT NULL CHECK (scope IN ('products','categories')),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN (
    'queued','running','cancel_requested','cancelled','interrupted','failed','completed'
  )),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt>=0),
  lease_token uuid,
  lease_until timestamptz,
  checkpoint jsonb CHECK (checkpoint IS NULL OR (jsonb_typeof(checkpoint)='object' AND pg_column_size(checkpoint)<=8192)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id,idempotency_key),
  CHECK ((lease_token IS NULL)=(lease_until IS NULL)),
  CHECK (state<>'running' OR lease_token IS NOT NULL),
  CHECK (lease_token IS NULL OR state IN ('running','cancel_requested'))
);
CREATE UNIQUE INDEX jobs_active_scope ON search_console.jobs(scope) WHERE lease_token IS NOT NULL;
CREATE INDEX jobs_claim ON search_console.jobs(number) WHERE state='queued';
CREATE INDEX jobs_lease ON search_console.jobs(lease_until) WHERE lease_token IS NOT NULL;

CREATE TABLE search_console.job_attempts (
  job_id uuid NOT NULL REFERENCES search_console.jobs(id),
  attempt integer NOT NULL CHECK (attempt>0),
  state text NOT NULL CHECK (state IN ('running','completed','interrupted','cancelled','failed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  error_code text CHECK (error_code IN ('lease_expired','handler_failed','worker_shutdown')),
  PRIMARY KEY (job_id,attempt),
  CHECK ((state='running')=(ended_at IS NULL))
);

CREATE TABLE search_console.job_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES search_console.jobs(id),
  attempt integer NOT NULL CHECK (attempt>=0),
  kind text NOT NULL CHECK (kind IN ('queued','claimed','checkpoint','cancel_requested','cancelled','completed','interrupted','failed','resumed','retried')),
  actor_id uuid REFERENCES search_console.admin_users(id),
  request_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_events_timeline ON search_console.job_events(job_id,id DESC);

REVOKE ALL ON search_console.jobs,search_console.job_attempts,search_console.job_events FROM PUBLIC;
GRANT SELECT (id,number,owner_id,idempotency_key,kind,scope,state,attempt,lease_until,checkpoint,created_at,updated_at)
  ON search_console.jobs TO search_console_api;
GRANT INSERT (id,owner_id,idempotency_key,kind,scope) ON search_console.jobs TO search_console_api;
GRANT UPDATE (state,updated_at) ON search_console.jobs TO search_console_api;
GRANT SELECT (id,number,kind,scope,state,attempt,lease_token,lease_until,checkpoint,created_at,updated_at)
  ON search_console.jobs TO search_console_worker;
GRANT UPDATE (state,attempt,lease_token,lease_until,checkpoint,updated_at) ON search_console.jobs TO search_console_worker;
GRANT SELECT ON search_console.job_attempts,search_console.job_events TO search_console_api;
GRANT SELECT,INSERT ON search_console.job_attempts TO search_console_worker;
GRANT UPDATE (state,ended_at,error_code) ON search_console.job_attempts TO search_console_worker;
GRANT INSERT (job_id,attempt,kind,actor_id,request_id) ON search_console.job_events TO search_console_api;
GRANT INSERT (job_id,attempt,kind) ON search_console.job_events TO search_console_worker;

-- Down Migration
DROP TABLE search_console.job_events,search_console.job_attempts,search_console.jobs;
REVOKE USAGE ON SCHEMA search_console FROM search_console_worker;
