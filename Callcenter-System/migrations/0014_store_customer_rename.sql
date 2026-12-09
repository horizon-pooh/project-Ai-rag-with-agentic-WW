-- 0014: final table and field names (DESIGN §4 "0014").
--
--   branches                     -> store            key: store (text, store code, e.g. S017)
--   branches.name                -> store.store_name
--   branches.ad_org_code            kept: branch code without company prefix (S017), matched with AD at login
--   every branch_id (bigint)     -> store_id (text) = store.store
--   line_users                   -> line_customer
--   line_users.phone_*           -> line_customer.mobile_masked / mobile_enc / mobile_hash
--   conversations.user_id        -> conversations.customer_id
--   messages                     -> ticket_message
--   staff_sessions.staff_id      -> staff_sessions.user_id     (staff on the web = "user")
--   admin_audit_log.actor_staff_id -> admin_audit_log.user_id
--   role value 'staff'           -> 'user' (staff_users.role, role_rules.role)
--   staff_users.email               added again (AD `mail`; was dropped in 0013)
--   event_jobs                      dropped: the worker queue is line_raw_events again
--                                   (process_status NULL = waiting, 'processing' = taken;
--                                   claimed_at, attempts, reply_token, reply_token_expires_at)
--   data_subject_requests           dropped (not in the sheet)
--
-- Before running: every branch needs branches.ad_org_code (the file stops and names the slugs
-- that do not have one): the store code is made from it.
--
-- Right after running: python scripts/reseal_customers.py --confirm
-- Customer names and mobiles are sealed with an AAD that held the old numeric branch id
-- ("line_users:<branch id>:<LINE user id>:name|phone", app/privacy/crypto.py). The keys are not
-- in the database, so they cannot be re-sealed here. This file keeps the old id -> store pairs in
-- legacy_branch_ids; the script re-seals every row with the new AAD
-- ("line_customer:<store>:<LINE user id>:name|mobile") and then drops that table. Until it has
-- run, names and full mobiles show as unknown on the web.

-- ---- 1. every branch has a code --------------------------------------------------------------------
DO $$
DECLARE
    missing text;
BEGIN
    SELECT string_agg(slug, ', ' ORDER BY slug) INTO missing FROM branches WHERE ad_org_code IS NULL;
    IF missing IS NOT NULL THEN
        RAISE EXCEPTION '0014: set branches.ad_org_code first for: %', missing;
    END IF;
END;
$$;

-- old id -> new code (empty on a new database)
CREATE TABLE legacy_branch_ids (
    branch_id bigint PRIMARY KEY,
    store     text NOT NULL UNIQUE
);
INSERT INTO legacy_branch_ids (branch_id, store)
SELECT id, ad_org_code FROM branches;

-- ---- 2. store_id (text) next to every branch_id ---------------------------------------------------
ALTER TABLE staff_users     ADD COLUMN store_id text;
ALTER TABLE line_raw_events ADD COLUMN store_id text;
ALTER TABLE line_users      ADD COLUMN store_id text;
ALTER TABLE conversations   ADD COLUMN store_id text;
ALTER TABLE tickets         ADD COLUMN store_id text;
ALTER TABLE messages        ADD COLUMN store_id text;
ALTER TABLE ticket_events   ADD COLUMN store_id text;
ALTER TABLE attachments     ADD COLUMN store_id text;

UPDATE staff_users t     SET store_id = l.store FROM legacy_branch_ids l WHERE l.branch_id = t.branch_id;
UPDATE line_raw_events t SET store_id = l.store FROM legacy_branch_ids l WHERE l.branch_id = t.branch_id;
UPDATE line_users t      SET store_id = l.store FROM legacy_branch_ids l WHERE l.branch_id = t.branch_id;
UPDATE conversations t   SET store_id = l.store FROM legacy_branch_ids l WHERE l.branch_id = t.branch_id;
UPDATE tickets t         SET store_id = l.store FROM legacy_branch_ids l WHERE l.branch_id = t.branch_id;
UPDATE messages t        SET store_id = l.store FROM legacy_branch_ids l WHERE l.branch_id = t.branch_id;
UPDATE attachments t     SET store_id = l.store FROM legacy_branch_ids l WHERE l.branch_id = t.branch_id;
-- ticket_events is append-only (forbid_update, 0003): this one fill is not a change of history
ALTER TABLE ticket_events DISABLE TRIGGER ticket_events_append_only;
UPDATE ticket_events t   SET store_id = l.store FROM legacy_branch_ids l WHERE l.branch_id = t.branch_id;
ALTER TABLE ticket_events ENABLE TRIGGER ticket_events_append_only;

-- ---- 3. drop branch_id; CASCADE also drops the FKs, UNIQUE (id, branch_id) and indexes on it ----
-- Dropped with it (made again in step 9): every FK to branches (id); line_users UNIQUE
-- (branch_id, line_user_id); UNIQUE (id, branch_id) of line_users, conversations, tickets,
-- messages; the composite FKs (x_id, branch_id); tickets_inbox_idx, tickets_closed_idx,
-- staff_users_branch_idx.
ALTER TABLE attachments     DROP COLUMN branch_id CASCADE;
ALTER TABLE ticket_events   DROP COLUMN branch_id CASCADE;
ALTER TABLE messages        DROP COLUMN branch_id CASCADE;
ALTER TABLE tickets         DROP COLUMN branch_id CASCADE;
ALTER TABLE conversations   DROP COLUMN branch_id CASCADE;
ALTER TABLE line_users      DROP COLUMN branch_id CASCADE;
ALTER TABLE line_raw_events DROP COLUMN branch_id CASCADE;
ALTER TABLE staff_users     DROP COLUMN branch_id CASCADE;
DROP TABLE data_subject_requests;   -- had the last FK to branches (id)

-- ---- 4. branches -> store --------------------------------------------------------------------------
ALTER TABLE branches DROP COLUMN id;            -- its PK goes with it; nothing refers to it any more
ALTER TABLE branches RENAME COLUMN name TO store_name;
ALTER TABLE branches ADD COLUMN store text;
UPDATE branches SET store = ad_org_code;
ALTER TABLE branches ALTER COLUMN store SET NOT NULL;
ALTER TABLE branches ADD CONSTRAINT store_pkey PRIMARY KEY (store);
ALTER TABLE branches ADD CONSTRAINT store_store_check CHECK (store ~ '^[A-Z0-9]{1,16}$');
ALTER TABLE branches RENAME TO store;

COMMENT ON COLUMN store.store IS
    'store code, e.g. S017, head office H090 (0014)';
COMMENT ON COLUMN store.ad_org_code IS
    'store code without the company prefix (S017, H090), matched with staff_users.org_code at login; NULL = match by ad_office_name';

-- ---- 5. messages -> ticket_message, line_users -> line_customer ------------------------------------
ALTER TABLE messages RENAME TO ticket_message;
ALTER INDEX messages_conversation_idx RENAME TO ticket_message_conversation_idx;
ALTER INDEX messages_raw_event_idx    RENAME TO ticket_message_raw_event_idx;
ALTER INDEX messages_ticket_idx       RENAME TO ticket_message_ticket_idx;
ALTER INDEX messages_retention_idx    RENAME TO ticket_message_retention_idx;

ALTER TABLE line_users RENAME TO line_customer;
ALTER TABLE line_customer RENAME COLUMN phone_masked TO mobile_masked;
ALTER TABLE line_customer RENAME COLUMN phone_enc    TO mobile_enc;
ALTER TABLE line_customer RENAME COLUMN phone_hash   TO mobile_hash;
ALTER INDEX line_users_phone_hash_idx        RENAME TO line_customer_mobile_hash_idx;
ALTER INDEX line_users_profile_unchecked_idx RENAME TO line_customer_profile_unchecked_idx;

ALTER TABLE conversations RENAME COLUMN user_id TO customer_id;
ALTER INDEX conversations_user_idx RENAME TO conversations_customer_idx;

-- Constraint names that still say "messages_" / "line_users_" / "branches_" (e.g.
-- messages_dedupe_key_key, branches_slug_key) keep their names: Postgres does not rename them
-- with the table, and nothing reads them except scripts/seed_test_branch.py (store_ prefix).

-- ---- 6. staff side: user_id, role 'user', email -----------------------------------------------------
ALTER TABLE staff_sessions  RENAME COLUMN staff_id TO user_id;
ALTER TABLE admin_audit_log RENAME COLUMN actor_staff_id TO user_id;
ALTER TABLE staff_users ADD COLUMN email text CHECK (char_length(email) <= 256);
COMMENT ON COLUMN staff_users.email IS 'AD mail at the last login; NULL = AD has none (0014)';

CREATE OR REPLACE FUNCTION audit_actor() RETURNS bigint
LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('app.actor_user_id', true), '')::bigint
$$;

CREATE OR REPLACE FUNCTION audit_role_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.role IS NULL THEN
            RETURN NULL;  -- a first login without a role is not a change
        END IF;
    ELSIF NEW.role IS NOT DISTINCT FROM OLD.role AND NEW.role_source IS NOT DISTINCT FROM OLD.role_source THEN
        RETURN NULL;      -- every login writes the role back; only real changes are logged
    END IF;
    INSERT INTO admin_audit_log (user_id, action, target_type, target_id, before, after)
    VALUES (
        audit_actor(),
        'role_changed',
        'staff_user',
        NEW.id::text,
        CASE WHEN TG_OP = 'UPDATE'
             THEN jsonb_build_object('role', OLD.role, 'source', OLD.role_source) END,
        jsonb_build_object('role', NEW.role, 'source', NEW.role_source)
    );
    RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION audit_role_rule() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    old_row jsonb := CASE WHEN TG_OP <> 'INSERT'
                          THEN jsonb_build_object('department', OLD.department, 'role', OLD.role, 'active', OLD.active) END;
    new_row jsonb := CASE WHEN TG_OP <> 'DELETE'
                          THEN jsonb_build_object('department', NEW.department, 'role', NEW.role, 'active', NEW.active) END;
BEGIN
    IF TG_OP = 'UPDATE' AND old_row = new_row THEN
        RETURN NULL;      -- only updated_at moved
    END IF;
    INSERT INTO admin_audit_log (user_id, action, target_type, target_id, before, after)
    VALUES (
        audit_actor(),
        CASE TG_OP WHEN 'INSERT' THEN 'role_rule_created'
                   WHEN 'UPDATE' THEN 'role_rule_updated'
                   ELSE 'role_rule_deleted' END,
        'role_rule',
        (CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END)::text,
        old_row,
        new_row
    );
    RETURN NULL;
END
$$;

-- 'staff' -> 'user' is a new name for the same right, not a role change: no audit rows for it
ALTER TABLE staff_users DROP CONSTRAINT staff_users_role_check, DROP CONSTRAINT staff_users_role_auto_check;
ALTER TABLE staff_users DISABLE TRIGGER staff_users_audit_role;
UPDATE staff_users SET role = 'user' WHERE role = 'staff';
ALTER TABLE staff_users ENABLE TRIGGER staff_users_audit_role;
ALTER TABLE staff_users
    ADD CONSTRAINT staff_users_role_check CHECK (role IS NULL OR role IN ('admin', 'user', 'dev')),
    ADD CONSTRAINT staff_users_role_auto_check CHECK (role_source IS DISTINCT FROM 'auto' OR role = 'user');
COMMENT ON COLUMN staff_users.role IS
    'NULL = no access yet; user | dev | admin. auto rows are recomputed at login, manual rows are kept (0011, 0014)';

ALTER TABLE role_rules DROP CONSTRAINT role_rules_role_check;
ALTER TABLE role_rules DISABLE TRIGGER role_rules_audit;
UPDATE role_rules SET role = 'user' WHERE role = 'staff';
ALTER TABLE role_rules ENABLE TRIGGER role_rules_audit;
ALTER TABLE role_rules
    ALTER COLUMN role SET DEFAULT 'user',
    ADD CONSTRAINT role_rules_role_check CHECK (role = 'user');

-- ---- 7. event_jobs -> back into line_raw_events -----------------------------------------------------
ALTER TABLE line_raw_events
    DROP CONSTRAINT line_raw_events_process_status_check,
    DROP CONSTRAINT line_raw_events_processed_check,
    ADD COLUMN claimed_at             timestamptz,
    ADD COLUMN attempts               integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    ADD COLUMN reply_token            text,
    ADD COLUMN reply_token_expires_at timestamptz;

UPDATE line_raw_events e
SET process_status = CASE WHEN j.status = 'processing' THEN 'processing' END,
    claimed_at = CASE WHEN j.status = 'processing' THEN j.claimed_at END,
    attempts = j.attempts,
    error = j.last_error,
    reply_token = j.reply_token,
    reply_token_expires_at = j.reply_token_expires_at
FROM event_jobs j
WHERE j.raw_event_id = e.id;

DROP TABLE event_jobs;

-- process_status: NULL = waiting in the queue, 'processing' = a worker holds it (claimed_at =
-- its lease), anything else = the result, written once with processed_at.
ALTER TABLE line_raw_events
    ADD CONSTRAINT line_raw_events_process_status_check
        CHECK (process_status IN ('processing', 'done', 'failed', 'skipped', 'coalesced')),
    ADD CONSTRAINT line_raw_events_processed_check
        CHECK ((process_status IS NULL OR process_status = 'processing') = (processed_at IS NULL)),
    ADD CONSTRAINT line_raw_events_claimed_check
        CHECK ((process_status = 'processing') = (claimed_at IS NOT NULL)),
    ADD CONSTRAINT line_raw_events_reply_token_check
        CHECK (reply_token IS NULL OR reply_token_expires_at IS NOT NULL);

-- the queue: rows not finished, per customer in arrival order (app/repositories/event_queue.py)
CREATE INDEX line_raw_events_queue_idx ON line_raw_events (store_id, line_user_id, id)
    WHERE process_status IS NULL OR process_status = 'processing';
CREATE INDEX line_raw_events_waiting_idx ON line_raw_events (id) WHERE process_status IS NULL;

-- ---- 8. store_id NOT NULL ---------------------------------------------------------------------------
ALTER TABLE line_raw_events ALTER COLUMN store_id SET NOT NULL;
ALTER TABLE line_customer   ALTER COLUMN store_id SET NOT NULL;
ALTER TABLE conversations   ALTER COLUMN store_id SET NOT NULL;
ALTER TABLE tickets         ALTER COLUMN store_id SET NOT NULL;
ALTER TABLE ticket_message  ALTER COLUMN store_id SET NOT NULL;
ALTER TABLE ticket_events   ALTER COLUMN store_id SET NOT NULL;
ALTER TABLE attachments     ALTER COLUMN store_id SET NOT NULL;

-- ---- 9. keys and indexes ----------------------------------------------------------------------------
-- No ON UPDATE CASCADE: a store code is a key and does not change (ticket_events is append-only,
-- so a cascaded update would be refused there anyway).
ALTER TABLE staff_users     ADD FOREIGN KEY (store_id) REFERENCES store (store) ON DELETE SET NULL;
ALTER TABLE line_raw_events ADD FOREIGN KEY (store_id) REFERENCES store (store);
ALTER TABLE line_customer   ADD FOREIGN KEY (store_id) REFERENCES store (store);

-- Customer tables point at each other with (id, store_id) pairs, so a row can never point at
-- another store's data (STRUCTURE_UX §9.1 #6); deleting a line_customer row removes the rest.
ALTER TABLE line_customer  ADD UNIQUE (store_id, line_user_id);
ALTER TABLE line_customer  ADD UNIQUE (id, store_id);
ALTER TABLE conversations  ADD UNIQUE (id, store_id);
ALTER TABLE tickets        ADD UNIQUE (id, store_id);
ALTER TABLE ticket_message ADD UNIQUE (id, store_id);

ALTER TABLE conversations  ADD FOREIGN KEY (customer_id, store_id)
    REFERENCES line_customer (id, store_id) ON DELETE CASCADE;
ALTER TABLE tickets        ADD FOREIGN KEY (conversation_id, store_id)
    REFERENCES conversations (id, store_id) ON DELETE CASCADE;
ALTER TABLE ticket_message ADD FOREIGN KEY (conversation_id, store_id)
    REFERENCES conversations (id, store_id) ON DELETE CASCADE;
ALTER TABLE ticket_events  ADD FOREIGN KEY (ticket_id, store_id)
    REFERENCES tickets (id, store_id) ON DELETE CASCADE;
ALTER TABLE attachments    ADD FOREIGN KEY (message_id, store_id)
    REFERENCES ticket_message (id, store_id) ON DELETE CASCADE;

CREATE INDEX tickets_inbox_idx     ON tickets (store_id, status, opened_at);
CREATE INDEX tickets_closed_idx    ON tickets (store_id, closed_at DESC) WHERE status = 'closed';
CREATE INDEX staff_users_store_idx ON staff_users (store_id) WHERE store_id IS NOT NULL;
