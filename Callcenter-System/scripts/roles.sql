-- Split the database roles: one owns the tables, one runs the app (DESIGN §4 "roles").
--
-- NOT RUN AND NOT TESTED by the author: the app role cannot create roles. Read it, then run it
-- once as the superuser, connected to the app database, with the app and the worker stopped:
--
--     psql -U postgres -d line_chat_v2 -v ON_ERROR_STOP=1 -f scripts/roles.sql
--     psql -U postgres -d line_chat_v2 -c "\password line_chat_owner"
--
-- then add to .env (the web app and the worker never read it):
--
--     MIGRATE_DATABASE_URL=postgresql://line_chat_owner:<password>@127.0.0.1:5432/line_chat_v2
--
-- Until this is run, line_chat owns everything and scripts/migrate.py uses DATABASE_URL.
--
--   line_chat_owner   owns the database, tables, sequences and functions. Used only by
--                     scripts/migrate.py and scripts/seed_test_branch.py --remove.
--   line_chat         the web app, the worker and the other scripts: rows only. It cannot create,
--                     alter, drop or truncate a table, and it cannot rewrite the evidence tables.
--
-- The whole file is one transaction: it either applies fully or not at all.

BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'line_chat_owner') THEN
        CREATE ROLE line_chat_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;  -- password: \password
    END IF;
END
$$;

-- Everything line_chat owns in this database (and the database itself) moves to the owner role.
-- The schema `public` belongs to the database owner, so after this line_chat cannot create in it.
REASSIGN OWNED BY line_chat TO line_chat_owner;
ALTER DATABASE line_chat_v2 OWNER TO line_chat_owner;

REVOKE ALL ON DATABASE line_chat_v2 FROM PUBLIC;
GRANT CONNECT ON DATABASE line_chat_v2 TO line_chat;
GRANT USAGE ON SCHEMA public TO line_chat;
REVOKE CREATE ON SCHEMA public FROM line_chat;

-- Rows only. TRUNCATE, REFERENCES and TRIGGER are never granted.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM line_chat;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO line_chat;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO line_chat;

-- Evidence tables are append-only for the app: a bug or a stolen app password cannot rewrite
-- them. Rows that go with an erased customer (ticket_events) are removed by ON DELETE CASCADE,
-- which runs with the owner's rights, so the app needs no DELETE here.
-- (data_subject_requests was here until migration 0014 dropped it.)
REVOKE UPDATE, DELETE ON admin_audit_log, ticket_events FROM line_chat;
REVOKE INSERT, UPDATE, DELETE ON schema_migrations FROM line_chat;

-- Tables and sequences that later migrations create (as line_chat_owner) get the same grants.
-- A new evidence table must add its own REVOKE in its migration.
ALTER DEFAULT PRIVILEGES FOR ROLE line_chat_owner IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO line_chat;
ALTER DEFAULT PRIVILEGES FOR ROLE line_chat_owner IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO line_chat;

COMMIT;

-- Check afterwards (as line_chat): both must fail with "permission denied".
--     CREATE TABLE x (i int);
--     DELETE FROM ticket_events;
