-- Up Migration
ALTER TABLE search_console.jobs ADD COLUMN options jsonb
  CHECK (options IS NULL OR (jsonb_typeof(options)='object' AND pg_column_size(options)<=2048));
GRANT SELECT (options),INSERT (options) ON search_console.jobs TO search_console_api;
GRANT SELECT (options) ON search_console.jobs TO search_console_worker;

-- Down Migration
ALTER TABLE search_console.jobs DROP COLUMN options;
