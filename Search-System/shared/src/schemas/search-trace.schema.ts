import {objectSchema,nullable} from "./contract-schema.helpers.js";
import {consoleEnvelope} from "../../../console-api/src/schemas/console-telemetry.schema.js";
import {fallbackCodes,rankingFunctions,traceStages} from "../runtime/search-trace.js";

const count={type:"integer",minimum:0};
const nullableCount=nullable(count);
const score=nullable({type:"number"});
const resolution=nullable({enum:["resolved","needs_clarification","constraint_conflict"]});
const trace=objectSchema({
  version:{const:"1"},
  engine:nullable({enum:["keyword-v2","hybrid-v1","hybrid-v2"]}),
  fallback:nullable({enum:fallbackCodes}),
  ranking_function:nullable({enum:rankingFunctions}),
  semantic_available:nullable({type:"boolean"}),
  category_status:resolution,filter_status:resolution,
  counts:objectSchema({categories:nullableCount,filter_branches:nullableCount,returned:nullableCount,
    resolved_features:nullableCount,resolved_specs:nullableCount,matches:nullableCount,alternatives:nullableCount}),
  eq_status:{enum:["not_applicable","resolved_by_sql","not_captured"]},
  eq:{type:"array",maxItems:12,items:objectSchema({
    category_id:{type:"string",pattern:"^[A-Z]{2}\\d{4}$"},attribute_id:{type:"string",pattern:"^AT\\d{4}$"},
    data_type:{enum:["number","text","boolean"]},
    unit_mode:{enum:["unitless","assumed_canonical","canonical_or_label","converted","unchanged"]},
    epsilon:nullable({type:"string",maxLength:41}),
  })},
  ranking:{type:"array",maxItems:10,items:objectSchema({
    position:count,article_id:count,match_type:{enum:["matches_applied_filters","alternative"]},
    keyword_score:score,keyword_rank:nullableCount,vector_score:score,vector_rank:nullableCount,rrf_score:score,
    difference_count:nullableCount,unknown_count:nullableCount,
  })},
  stages:{type:"array",maxItems:traceStages.length,items:objectSchema({
    stage:{enum:traceStages},duration_ms:count,calls:count,failed:count,incomplete:count,
  })},
  truncated:{type:"boolean"},
});

export const searchTraceResponseSchema=objectSchema({...consoleEnvelope,status:{const:"ok"},
  search_request_id:{type:"string",maxLength:36},capture:{enum:["captured","not_captured","not_applicable"]},
  trace:nullable(trace),
});
