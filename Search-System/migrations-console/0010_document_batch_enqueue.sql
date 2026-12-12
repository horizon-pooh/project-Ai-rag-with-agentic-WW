-- Up Migration
GRANT INSERT (checkpoint) ON search_console.jobs TO search_console_api;

-- Down Migration
REVOKE INSERT (checkpoint) ON search_console.jobs FROM search_console_api;
