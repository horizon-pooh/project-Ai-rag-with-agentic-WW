-- Up Migration
-- Feature-specific migrations must grant only the privileges they need.
CREATE SCHEMA search_console AUTHORIZATION search_console_migrator;
REVOKE ALL ON SCHEMA search_console FROM PUBLIC;
GRANT USAGE ON SCHEMA search_console TO search_console_api;

-- Down Migration
-- No CASCADE: never drop Console feature tables implicitly.
DROP SCHEMA search_console;
