import type {Pool,PoolClient} from "pg";
import type {SearchRoute,SearchTelemetryEvent,SearchOutcome} from "../../../shared/src/runtime/search-telemetry.js";
import type {SearchTrace} from "../../../shared/src/runtime/search-trace.js";

export const MAX_LOG_PAGE=100;
export const MAX_METRIC_MINUTES=1440;
const latencyBounds=[0,10,25,50,100,250,500,1000,5000,15000];

export interface LogQuery {
  route?:SearchRoute;
  outcome?:SearchOutcome;
  http_status?:number;
  request_id?:string;
  from?:string;
  to?:string;
  cursor?:string;
  limit?:number;
}

interface MetricRow {
  window_start:Date;
  as_of:Date;
  minute:Date|null;
  route:SearchRoute|null;
  status_class:number|null;
  latency_bucket:number|null;
  requests:number;
  semantic_requests:number;
  duration_sum_ms:number;
  duration_max_ms:number;
  server_errors:number;
}

export function createConsoleTelemetryReader(database:Pick<Pool,"connect">) {
  async function read<T>(work:(client:PoolClient)=>Promise<T>) {
    const client=await database.connect();
    let success=false;
    try {
      const result=await work(client);
      success=true;
      return result;
    } finally {client.release(!success);}
  }

  return {
    async trace(requestId:string) {
      return read(async client=>(await client.query<{route:SearchRoute;trace:SearchTrace|null}>(`
        SELECT route,trace FROM search_console.request_history
        WHERE request_id=$1 AND finished_at>now()-interval '24 hours'`,[requestId])).rows[0]??null);
    },
    async logs({route,outcome,http_status,request_id,from,to,cursor,limit=50}:LogQuery) {
      const [beforeTime,beforeId]=cursor?.split("~")??[];
      const rows=await read(async client=>(await client.query<SearchTelemetryEvent>(`
        SELECT request_id,route,http_status,duration_ms,outcome,request_summary,response_summary,source,
          to_char(finished_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS finished_at
        FROM search_console.request_history
        WHERE finished_at>now()-interval '24 hours'
          AND ($1::text IS NULL OR route=$1)
          AND ($2::text IS NULL OR outcome=$2)
          AND ($3::smallint IS NULL OR http_status=$3)
          AND ($4::uuid IS NULL OR request_id=$4)
          AND ($5::timestamptz IS NULL OR (finished_at,request_id)<($5::timestamptz,$6::uuid))
          AND ($7::timestamptz IS NULL OR finished_at>=$7)
          AND ($8::timestamptz IS NULL OR finished_at<$8)
        ORDER BY finished_at DESC,request_id DESC LIMIT $9`,
      [route,outcome,http_status,request_id,beforeTime,beforeId,from,to,limit+1])).rows);
      const items=rows.slice(0,limit),last=items.at(-1);
      return {items,next_cursor:rows.length>limit && last?`${last.finished_at}~${last.request_id}`:null};
    },
    async metrics(minutes:number) {
      const rows=await read(async client=>(await client.query<MetricRow>(`
        WITH bounds AS (
          SELECT statement_timestamp() AS as_of,
            date_trunc('minute',statement_timestamp())-($1::int-1)*interval '1 minute' AS window_start
        )
        SELECT window_start,as_of,minute,route,status_class,latency_bucket,
          coalesce(sum(request_count),0)::float8 AS requests,
          coalesce(sum(semantic_count),0)::float8 AS semantic_requests,
          coalesce(sum(duration_sum_ms),0)::float8 AS duration_sum_ms,
          coalesce(max(duration_max_ms),0) AS duration_max_ms,
          coalesce(sum(request_count) FILTER (WHERE status_class=5),0)::float8 AS server_errors
        FROM bounds LEFT JOIN search_console.search_metric_minutes
          ON minute BETWEEN window_start AND as_of
        GROUP BY window_start,as_of,GROUPING SETS ((route,status_class,latency_bucket),(minute))
        ORDER BY minute`,[minutes])).rows);
      const {window_start,as_of}=rows[0]!;
      const totals={requests:0,semantic_requests:0};
      const by_route={search:0,details:0},by_status_class=Array<number>(6).fill(0);
      const buckets=latencyBounds.map((from_ms,index)=>({
        from_ms,to_ms:latencyBounds[index+1]??null,count:0,
      }));
      let sum_ms=0,max_ms=0;
      const series=[];
      for(const row of rows) {
        if(row.minute!==null)series.push({
          minute:row.minute.toISOString(),requests:row.requests,server_errors:row.server_errors,
        });
        if(row.route===null || row.status_class===null || row.latency_bucket===null)continue;
        totals.requests+=row.requests;
        totals.semantic_requests+=row.semantic_requests;
        by_route[row.route]+=row.requests;
        by_status_class[row.status_class]!+=row.requests;
        buckets[row.latency_bucket]!.count+=row.requests;
        sum_ms+=row.duration_sum_ms;
        max_ms=Math.max(max_ms,row.duration_max_ms);
      }
      let cumulative=0;
      const p95_bucket=totals.requests?buckets.findIndex(bucket=>{
        cumulative+=bucket.count;
        return cumulative>=Math.ceil(totals.requests*0.95);
      }):null;
      return {
        window:{minutes,from:window_start.toISOString(),to:as_of.toISOString()},
        totals,by_route,by_status_class,series,
        latency:{sum_ms,max_ms:totals.requests?max_ms:null,p95_bucket,buckets},
      };
    },
  };
}

export type ConsoleTelemetryReader=ReturnType<typeof createConsoleTelemetryReader>;
