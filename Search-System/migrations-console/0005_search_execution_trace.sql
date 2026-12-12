-- Up Migration
ALTER TABLE search_console.request_history
  ADD COLUMN trace jsonb
  CHECK (trace IS NULL OR (
    route='search' AND jsonb_typeof(trace)='object' AND pg_column_size(trace)<=16384
  ));

-- Down Migration
ALTER TABLE search_console.request_history DROP COLUMN trace;
