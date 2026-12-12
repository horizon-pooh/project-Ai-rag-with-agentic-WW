import type {Pool} from "pg";
import type {SearchTelemetryEvent,SearchTelemetryWriter} from "../runtime/search-telemetry.js";

/** Writes only to the verified Console DB. History and metrics commit together. */
export function createSearchTelemetryWriter(database:Pick<Pool,"connect">,
  onCommitted?:(batch:readonly SearchTelemetryEvent[])=>void):SearchTelemetryWriter {
  return async batch=>{
    const client=await database.connect();
    let committed=false;
    let insertedIds:Set<string>;
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout='1000ms'; SET LOCAL lock_timeout='350ms'");
      // Serialize trimming across concurrent app processes, independently of migration locks.
      await client.query("SELECT pg_advisory_xact_lock(18000,37)");
      const result=await client.query<{request_id:string}>(`WITH inserted AS (
        INSERT INTO search_console.request_history
          (request_id,finished_at,route,http_status,duration_ms,outcome,request_summary,response_summary,source,trace)
        SELECT request_id,finished_at,route,http_status,duration_ms,outcome,request_summary,response_summary,coalesce(source,'public'),trace
        FROM jsonb_to_recordset($1::jsonb) AS events(request_id uuid,finished_at timestamptz,route text,
          http_status smallint,duration_ms integer,outcome text,request_summary jsonb,response_summary jsonb,source text,trace jsonb)
        WHERE finished_at > now()-interval '24 hours' AND finished_at <= now()+interval '1 minute'
        ON CONFLICT (request_id) DO NOTHING
        RETURNING request_id,finished_at,route,http_status,duration_ms,response_summary,source
      ), aggregated AS (
      INSERT INTO search_console.search_metric_minutes AS metrics
        (minute,route,status_class,latency_bucket,request_count,duration_sum_ms,duration_max_ms,semantic_count)
      SELECT date_trunc('minute',finished_at),route,CASE WHEN http_status=499 THEN 0 ELSE http_status/100 END,
        width_bucket(duration_ms,ARRAY[10,25,50,100,250,500,1000,5000,15000]),
        count(*),sum(duration_ms),max(duration_ms),count(*) FILTER (WHERE response_summary->>'semantic_available'='true')
      FROM inserted WHERE source='public' GROUP BY 1,2,3,4
      ON CONFLICT (minute,route,status_class,latency_bucket) DO UPDATE SET
        request_count=metrics.request_count+excluded.request_count,
        duration_sum_ms=metrics.duration_sum_ms+excluded.duration_sum_ms,
        duration_max_ms=greatest(metrics.duration_max_ms,excluded.duration_max_ms),
        semantic_count=metrics.semantic_count+excluded.semantic_count
      )
      SELECT request_id FROM inserted`,[JSON.stringify(batch)]);
      insertedIds=new Set(result.rows.map(row=>row.request_id));
      await client.query(`DELETE FROM search_console.request_history
        WHERE finished_at<=now()-interval '24 hours' OR request_id IN (
          SELECT request_id FROM search_console.request_history ORDER BY finished_at DESC,request_id DESC OFFSET 200
        );
        DELETE FROM search_console.search_metric_minutes WHERE minute<date_trunc('minute',now())-interval '24 hours'`);
      await client.query("COMMIT");
      committed=true;
    } finally {
      // On any failure discard the connection: PostgreSQL rolls back on socket close,
      // including when the client read timed out with SQL still in flight.
      client.release(!committed);
    }
    onCommitted?.(batch.filter(event=>insertedIds.delete(event.request_id)));
  };
}
