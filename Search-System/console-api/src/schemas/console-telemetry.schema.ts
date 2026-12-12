import {searchOutcomes} from "../../../shared/src/runtime/search-telemetry.js";
import {objectSchema,nullable} from "../../../shared/src/schemas/contract-schema.helpers.js";

export const consoleEnvelope={version:{const:"1"},request_id:{type:"string",maxLength:100}};
const uuid="[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const requestId={type:"string",pattern:`^${uuid}$`};
const timestamp={type:"string",maxLength:32};
const count={type:"integer",minimum:0};
const boolean={type:"boolean"};
const capture={const:"redacted"};
const route={enum:["search","details"]};
const outcome={enum:searchOutcomes};
const httpStatus={type:"integer",minimum:100,maximum:599};
const utcTime="\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}";
const instant={type:"string",pattern:`^${utcTime}\\.\\d{3}Z$`};
const cursor={type:"string",pattern:`^${utcTime}\\.\\d{6}Z~${uuid}$`};
const positiveQueryInteger={type:"string",pattern:"^[1-9][0-9]{0,3}$"};

export const logQuerySchema=objectSchema({
  route,outcome,http_status:{type:"string",pattern:"^[1-5][0-9]{2}$"},request_id:requestId,
  from:instant,to:instant,cursor,limit:positiveQueryInteger,
},[]);
export const logParamsSchema=objectSchema({request_id:requestId});
export const metricQuerySchema=objectSchema({minutes:positiveQueryInteger},[]);

export const logSchema=objectSchema({
  request_id:requestId,finished_at:timestamp,route,http_status:httpStatus,duration_ms:count,outcome,
  source:{enum:["public","playground"]},
  request_summary:nullable(objectSchema({
    capture,has_query:boolean,has_semantic_query:boolean,has_exact:boolean,category_id_count:count,
    brand_count:count,feature_count:count,spec_count:count,has_price:boolean,
  })),
  response_summary:nullable(objectSchema({
    capture,semantic_available:boolean,returned_count:count,issue_count:count,
  },["capture"])),
});
const ok={...consoleEnvelope,status:{const:"ok"}};
export const logsSchema=objectSchema({...ok,items:{type:"array",items:logSchema},next_cursor:nullable(cursor)});
export const logDetailSchema=objectSchema({...ok,item:logSchema});
export const metricsSchema=objectSchema({...ok,
  window:objectSchema({minutes:count,from:timestamp,to:timestamp}),
  totals:objectSchema({requests:count,semantic_requests:count}),
  by_route:objectSchema({search:count,details:count}),
  by_status_class:{type:"array",items:count,minItems:6,maxItems:6},
  series:{type:"array",items:objectSchema({minute:timestamp,requests:count,server_errors:count})},
  latency:objectSchema({
    sum_ms:count,max_ms:nullable(count),p95_bucket:nullable(count),
    buckets:{type:"array",items:objectSchema({from_ms:count,to_ms:nullable(count),count})},
  }),
});
