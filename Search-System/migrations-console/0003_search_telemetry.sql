-- Up Migration
CREATE TABLE search_console.request_history (
  request_id uuid PRIMARY KEY,
  finished_at timestamptz NOT NULL,
  route text NOT NULL CHECK (route IN ('search','details')),
  http_status smallint NOT NULL CHECK (http_status BETWEEN 100 AND 599),
  duration_ms integer NOT NULL CHECK (duration_ms BETWEEN 0 AND 3600000),
  outcome text NOT NULL CHECK (outcome IN ('ok','no_matches','needs_clarification','not_found',
    'invalid_request','constraint_conflict','search_unavailable','client_disconnected','other')),
  request_summary jsonb CHECK (pg_column_size(request_summary)<=2048),
  response_summary jsonb CHECK (pg_column_size(response_summary)<=2048)
);
CREATE INDEX request_history_finished ON search_console.request_history(finished_at DESC,request_id DESC);

CREATE TABLE search_console.search_metric_minutes (
  minute timestamptz NOT NULL,
  route text NOT NULL CHECK (route IN ('search','details')),
  status_class smallint NOT NULL CHECK (status_class BETWEEN 0 AND 5),
  latency_bucket smallint NOT NULL CHECK (latency_bucket BETWEEN 0 AND 9),
  request_count bigint NOT NULL CHECK (request_count>0),
  duration_sum_ms bigint NOT NULL CHECK (duration_sum_ms>=0),
  duration_max_ms integer NOT NULL CHECK (duration_max_ms BETWEEN 0 AND 3600000),
  semantic_count bigint NOT NULL CHECK (semantic_count BETWEEN 0 AND request_count),
  PRIMARY KEY (minute,route,status_class,latency_bucket)
);
REVOKE ALL ON search_console.request_history,search_console.search_metric_minutes FROM PUBLIC;
GRANT SELECT,INSERT,DELETE ON search_console.request_history TO search_console_api;
GRANT SELECT,INSERT,DELETE ON search_console.search_metric_minutes TO search_console_api;
GRANT UPDATE (request_count,duration_sum_ms,duration_max_ms,semantic_count)
  ON search_console.search_metric_minutes TO search_console_api;

-- Down Migration
DROP TABLE search_console.search_metric_minutes;
DROP TABLE search_console.request_history;
