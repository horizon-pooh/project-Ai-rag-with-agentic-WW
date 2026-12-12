-- Up Migration
GRANT USAGE ON SCHEMA search_console TO search_telemetry_writer;
GRANT SELECT (request_id,finished_at,route,http_status,duration_ms,response_summary,source),
  INSERT,DELETE ON search_console.request_history TO search_telemetry_writer;
GRANT SELECT,INSERT,DELETE ON search_console.search_metric_minutes TO search_telemetry_writer;
GRANT UPDATE (request_count,duration_sum_ms,duration_max_ms,semantic_count)
  ON search_console.search_metric_minutes TO search_telemetry_writer;

CREATE TABLE search_console.worker_heartbeat (
  singleton boolean PRIMARY KEY CHECK (singleton),
  seen_at timestamptz NOT NULL
);
REVOKE ALL ON search_console.worker_heartbeat FROM PUBLIC;
GRANT SELECT ON search_console.worker_heartbeat TO search_console_api;
GRANT SELECT,INSERT,UPDATE (seen_at) ON search_console.worker_heartbeat TO search_console_worker;

-- Down Migration
DROP TABLE search_console.worker_heartbeat;
REVOKE UPDATE (request_count,duration_sum_ms,duration_max_ms,semantic_count)
  ON search_console.search_metric_minutes FROM search_telemetry_writer;
REVOKE SELECT,INSERT,DELETE ON search_console.search_metric_minutes FROM search_telemetry_writer;
REVOKE SELECT (request_id,finished_at,route,http_status,duration_ms,response_summary,source),
  INSERT,DELETE ON search_console.request_history FROM search_telemetry_writer;
REVOKE USAGE ON SCHEMA search_console FROM search_telemetry_writer;
