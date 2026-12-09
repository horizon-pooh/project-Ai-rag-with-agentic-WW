-- 0001: branches, staff, sessions, admin audit, ops flags (DESIGN §4.1, §4.7)
-- Applied by scripts/migrate.py in file-name order, each file in one transaction (no BEGIN/COMMIT here).
-- Rule (DESIGN §4): never edit a migration that has been applied; add a new file instead
-- (migrate.py refuses to run if an applied file's checksum changed).
-- Customer tables (line_users, conversations, messages, tickets...) wait for the
-- "ของเดิม" spec and the messages.text / hard-vs-soft delete decisions (DESIGN §11).

-- Shared guard for append-only tables: UPDATE is never allowed (DELETE stays possible
-- for retention jobs and cascades).
CREATE FUNCTION forbid_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TABLE branches (
    id                      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    slug                    text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{2,40}$'),  -- /webhook/{slug}
    name                    text NOT NULL,
    -- exact AD physicalDeliveryOfficeName, copied from AD (DESIGN §4.10); NULL = not matched yet
    ad_office_name          text UNIQUE CHECK (ad_office_name = btrim(ad_office_name)),
    -- name of the secret set, not the secret (app/services/secrets.py)
    line_channel_ref        text NOT NULL UNIQUE CHECK (line_channel_ref ~ '^[A-Za-z0-9_]{1,40}$'),
    phone                   text,
    business_hours          jsonb,
    unclaimed_alert_minutes integer NOT NULL DEFAULT 10 CHECK (unclaimed_alert_minutes > 0),
    -- value not decided yet (DESIGN §11); placeholder default
    ticket_timeout_minutes  integer NOT NULL DEFAULT 240 CHECK (ticket_timeout_minutes > 0),
    active                  boolean NOT NULL DEFAULT true,
    created_at              timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE staff_users (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ad_guid       uuid NOT NULL UNIQUE,            -- objectGUID: stable even if the username is reused
    ad_domain     text NOT NULL,                   -- NetBIOS: EXAMPLE
    ad_username   text NOT NULL,                   -- sAMAccountName
    employee_id   text,
    name          text,
    name_th       text,
    email         text,
    department    text,
    title         text,
    office        text,                            -- physicalDeliveryOfficeName
    role          text NOT NULL CHECK (role IN ('admin', 'staff')),  -- from AD groups at login
    active        boolean NOT NULL DEFAULT true,   -- the only column the app owns (block/unblock)
    ad_synced_at  timestamptz NOT NULL,
    last_login_at timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_users_login_idx ON staff_users (ad_domain, lower(ad_username));

CREATE TABLE staff_sessions (
    token_hash   bytea PRIMARY KEY,                -- sha256 of the cookie token; the token itself is never stored
    staff_id     bigint NOT NULL REFERENCES staff_users (id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz NOT NULL,             -- at most one shift (DESIGN §8)
    revoked_at   timestamptz,
    on_duty      boolean NOT NULL DEFAULT false,   -- "เข้ากะ" switch
    CHECK (expires_at > created_at)
);
CREATE INDEX staff_sessions_live_idx ON staff_sessions (staff_id) WHERE revoked_at IS NULL;

CREATE TABLE admin_audit_log (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_staff_id bigint REFERENCES staff_users (id),  -- NULL = system (e.g. role change seen at AD sync)
    action         text NOT NULL,
    target_type    text NOT NULL,
    target_id      text,
    before         jsonb,
    after          jsonb,
    at             timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER admin_audit_log_append_only
    BEFORE UPDATE ON admin_audit_log
    FOR EACH ROW EXECUTE FUNCTION forbid_update();

CREATE TABLE ops_flags (
    key        text PRIMARY KEY,                   -- e.g. 'kill_switch'
    value      jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
