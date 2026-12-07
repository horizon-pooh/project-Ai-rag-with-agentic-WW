-- Up Migration
CREATE TABLE search_console.admin_users (
  id uuid PRIMARY KEY,
  username text UNIQUE NOT NULL CHECK (username ~ '^[a-z0-9][a-z0-9_.-]{2,63}$'),
  password_hash text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE search_console.admin_sessions (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  user_id uuid NOT NULL REFERENCES search_console.admin_users(id),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '8 hours'),
  revoked_at timestamptz
);
CREATE INDEX admin_sessions_expiry ON search_console.admin_sessions(expires_at);
CREATE TABLE search_console.admin_auth_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event text NOT NULL CHECK (event IN ('bootstrap','login_success','login_failure','logout')),
  user_id uuid REFERENCES search_console.admin_users(id),
  request_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON search_console.admin_users,search_console.admin_sessions,search_console.admin_auth_audit FROM PUBLIC;
GRANT SELECT (id,username,password_hash,enabled) ON search_console.admin_users TO search_console_api;
GRANT SELECT ON search_console.admin_sessions TO search_console_api;
GRANT INSERT (token_hash,user_id) ON search_console.admin_sessions TO search_console_api;
GRANT UPDATE (revoked_at) ON search_console.admin_sessions TO search_console_api;
GRANT INSERT (event,user_id,request_id) ON search_console.admin_auth_audit TO search_console_api;

-- Down Migration
DROP TABLE search_console.admin_auth_audit;
DROP TABLE search_console.admin_sessions;
DROP TABLE search_console.admin_users;
