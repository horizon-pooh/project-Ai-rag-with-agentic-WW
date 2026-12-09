-- Up Migration
ALTER TABLE search_console.request_history
  ADD COLUMN source text NOT NULL DEFAULT 'public'
  CHECK (source='public' OR (source='playground' AND route='search'));

-- Down Migration
ALTER TABLE search_console.request_history DROP COLUMN source;
