-- 0011: roles live in our database, not in .env (DESIGN §1 "Role", §4 "0011", §8).
--
-- AD only proves who the person is and which branch they belong to. The role is kept here:
--   staff_users.role         NULL = no access yet | staff (the web calls it "user") | dev | admin
--   staff_users.role_source  auto   = recomputed at every login from role_rules (staff only)
--                            manual = set by an admin on the web (or scripts/grant_role.py);
--                                     a login never overwrites it
-- role_rules gives `staff` automatically to a department (thousands of users, one branch each).
-- No rule can give admin or dev: those are manual only.
--
-- Every role change and every rule change is written to admin_audit_log by a trigger. The actor
-- comes from `SELECT set_config('app.actor_staff_id', '<staff id>', true)` in the same
-- transaction; empty = the system (a login) or someone running SQL by hand.
--
-- All current roles came from ROLE_CHECK=off (anyone who logged in became admin), so they are
-- cleared and every live session is revoked. Run right after this file:
--     python scripts/grant_role.py EXAMPLE\somchai admin

-- ---- staff_users.role / role_source --------------------------------------------------------

ALTER TABLE staff_users DROP CONSTRAINT staff_users_role_check;
ALTER TABLE staff_users ALTER COLUMN role DROP NOT NULL;
ALTER TABLE staff_users ADD COLUMN role_source text;

COMMENT ON COLUMN staff_users.role IS
    'NULL = no access yet; staff | dev | admin. auto rows are recomputed at login, manual rows are kept (0011)';
COMMENT ON COLUMN staff_users.role_source IS
    'auto = from role_rules at login (staff only); manual = set by an admin; NULL together with role';

-- ---- role_rules ----------------------------------------------------------------------------

CREATE TABLE role_rules (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- department as app.auth.ldap.department_key() gives it: branch code removed from the end,
    -- spaces collapsed ("Customer Service Section(RSP)" -> "Customer Service Section")
    department  text NOT NULL UNIQUE
                CHECK (department = btrim(department) AND department <> '' AND char_length(department) <= 128),
    role        text NOT NULL DEFAULT 'staff' CHECK (role = 'staff'),
    active      boolean NOT NULL DEFAULT true,
    created_by  bigint REFERENCES staff_users (id),   -- NULL = added by SQL / a script
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ---- audit triggers ------------------------------------------------------------------------

CREATE FUNCTION audit_actor() RETURNS bigint
LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('app.actor_staff_id', true), '')::bigint
$$;

CREATE FUNCTION audit_role_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.role IS NULL THEN
            RETURN NULL;  -- a first login without a role is not a change
        END IF;
    ELSIF NEW.role IS NOT DISTINCT FROM OLD.role AND NEW.role_source IS NOT DISTINCT FROM OLD.role_source THEN
        RETURN NULL;      -- every login writes the role back; only real changes are logged
    END IF;
    INSERT INTO admin_audit_log (actor_staff_id, action, target_type, target_id, before, after)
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

CREATE TRIGGER staff_users_audit_role
    AFTER INSERT OR UPDATE OF role, role_source ON staff_users
    FOR EACH ROW EXECUTE FUNCTION audit_role_change();

CREATE FUNCTION audit_role_rule() RETURNS trigger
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
    INSERT INTO admin_audit_log (actor_staff_id, action, target_type, target_id, before, after)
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

CREATE TRIGGER role_rules_audit
    AFTER INSERT OR UPDATE OR DELETE ON role_rules
    FOR EACH ROW EXECUTE FUNCTION audit_role_rule();

-- ---- clear the roles that came from ROLE_CHECK=off -------------------------------------------
-- After the triggers, so each cleared role is in admin_audit_log (actor NULL = system).

UPDATE staff_users SET role = NULL WHERE role IS NOT NULL;
UPDATE staff_sessions SET revoked_at = now() WHERE revoked_at IS NULL;

ALTER TABLE staff_users
    ADD CONSTRAINT staff_users_role_check
        CHECK (role IS NULL OR role IN ('admin', 'staff', 'dev')),
    ADD CONSTRAINT staff_users_role_source_check
        CHECK (role_source IN ('auto', 'manual')),
    ADD CONSTRAINT staff_users_role_pair_check
        CHECK ((role IS NULL) = (role_source IS NULL)),
    ADD CONSTRAINT staff_users_role_auto_check
        CHECK (role_source IS DISTINCT FROM 'auto' OR role = 'staff');  -- rules give staff only

-- Admin page lists ("pending" = no role yet, admins for the last-admin check).
CREATE INDEX staff_users_role_idx ON staff_users (role) WHERE role IS NOT NULL;
