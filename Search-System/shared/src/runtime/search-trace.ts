import type {CatalogSearchSnapshot} from "../types/catalog-read.types.js";

export const traceStages=["validation","category_probe","category_preparation","product_probe","product_preparation",
  "category_resolution","ranking","product_facts","response_mapping","response_validation"] as const;
type Stage=typeof traceStages[number];
export const rankingFunctions=["search_products_keyword","search_products_hybrid_v2"] as const;
type RankingFunction=typeof rankingFunctions[number];
export const fallbackCodes=[
  "product_hybrid_filters_unresolved","product_hybrid_identity_lock","product_hybrid_model_unavailable",
  "product_hybrid_coverage_incomplete","product_hybrid_empty_scope","product_hybrid_scope_too_large",
  "product_hybrid_scope_changed","product_hybrid_sort_bypassed","product_hybrid_no_strict_candidates",
  "product_hybrid_empty_candidates","product_hybrid_scores_incomplete","product_hybrid_invalid_response",
  "product_hybrid_timeout","product_hybrid_http_error","product_hybrid_network_error",
  "product_hybrid_invalid_configuration","product_hybrid_invalid_input","product_hybrid_input_too_long",
  "product_hybrid_model_mismatch","product_hybrid_cancelled","product_hybrid_deadline_exceeded",
  "product_hybrid_response_too_large","product_hybrid_retry_after_exceeds_budget","product_hybrid_capacity_exceeded",
] as const;
const engines=["keyword-v2","hybrid-v1","hybrid-v2"] as const;
type Engine=typeof engines[number];
type Fallback=typeof fallbackCodes[number];

const RANK_LIMIT=10,EQ_LIMIT=12;
const number=(value:unknown)=>typeof value==="number" && Number.isFinite(value)?value:null;
const category=(value:string)=>/^[A-Z]{2}\d{4}$/.test(value);
const safeCount=(value:unknown)=>typeof value==="number" && Number.isSafeInteger(value) && value>=0?value:null;

function evidence(snapshot:CatalogSearchSnapshot) {
  const {search,category_resolution,request}=snapshot;
  const branches=search?.filter_resolution?.branches??[];
  const eq=[];
  collect: for(const branch of branches) {
    if(!category(branch.category_id))continue;
    for(const spec of branch.resolved_specs) {
      if(spec.op!=="eq" || !/^AT\d{4}$/.test(spec.attribute_id))continue;
      eq.push({category_id:branch.category_id,attribute_id:spec.attribute_id,data_type:spec.data_type,
        unit_mode:spec.unit_mode,
        epsilon:/^\d{1,20}(?:\.\d{1,20})?$/.test(spec.comparison_epsilon)?spec.comparison_epsilon:null});
      if(eq.length>EQ_LIMIT)break collect;
    }
  }
  const results=search?.results??[];
  return {
    engine:engines.find(engine=>engine===search?.engine_version)??null,
    fallback:fallbackCodes.find(code=>search?.warnings.some(warning=>warning.code===code))??null,
    semantic_available:search?.semantic_available??null,
    category_status:category_resolution.status,
    filter_status:search?.filter_resolution?.status??null,
    counts:{
      categories:category_resolution.category_ids.length,
      filter_branches:search?.filter_resolution?branches.length:null,
      resolved_features:search?.filter_resolution?branches.reduce((count,branch)=>count+branch.resolved_features.length,0):null,
      resolved_specs:search?.filter_resolution?branches.reduce((count,branch)=>count+branch.resolved_specs.length,0):null,
      returned:search?results.length:null,
      matches:safeCount(search?.meta?.total_matches),
      alternatives:safeCount(search?.meta?.total_alternatives),
    },
    eq_status:!request.filters.specs?.some(spec=>spec.op==="eq")?"not_applicable" as const:
      eq.length?"resolved_by_sql" as const:"not_captured" as const,
    eq: eq.slice(0,EQ_LIMIT),
    ranking:results.slice(0,RANK_LIMIT).map((hit,index)=>({
      position:index+1,article_id:hit.article_id,match_type:hit.match_type,
      keyword_score:number(hit.keyword_score),keyword_rank:safeCount(hit.keyword_rank),
      vector_score:number(hit.vector_score),vector_rank:safeCount(hit.vector_rank),rrf_score:number(hit.rrf_score),
      difference_count:safeCount(hit.difference_count),unknown_count:safeCount(hit.unknown_count),
    })),
    truncated:eq.length>EQ_LIMIT || results.length>RANK_LIMIT,
  };
}

export interface SearchTrace extends Omit<ReturnType<typeof evidence>,"eq_status"|"counts"|"category_status"> {
  version:"1";
  engine:Engine|null;
  fallback:Fallback|null;
  ranking_function:RankingFunction|null;
  stages:Array<{stage:Stage;duration_ms:number;calls:number;failed:number;incomplete:number}>;
  counts:{[Key in keyof ReturnType<typeof evidence>["counts"]]:number|null};
  category_status:ReturnType<typeof evidence>["category_status"]|null;
  eq_status:"not_applicable"|"resolved_by_sql"|"not_captured";
}

export function createSearchTrace() {
  const stages=new Map<Stage,SearchTrace["stages"][number]>();
  let rankingFunction:RankingFunction|null=null,result:ReturnType<typeof evidence>|null=null;
  return {
    start(stage:Stage) {
      const began=performance.now();
      const metric=stages.get(stage)??{stage,duration_ms:0,calls:0,failed:0,incomplete:0};
      stages.set(stage,metric);
      metric.calls++;
      metric.incomplete++;
      return (failed=false)=>{
        metric.duration_ms+=Math.max(0,performance.now()-began);
        if(failed)metric.failed++;
        metric.incomplete--;
      };
    },
    rankingFunction(value:RankingFunction){rankingFunction=value;},
    snapshot(value:CatalogSearchSnapshot){
      // Trace extraction is best effort; it must never turn a valid Search result into an error.
      try {result=evidence(value);} catch {result=null;}
    },
    finish():SearchTrace {
      return {version:"1",ranking_function:rankingFunction,
        stages:[...stages.values()].map(stage=>({...stage,duration_ms:Math.round(stage.duration_ms)})),
        ...(result??{engine:null,fallback:null,semantic_available:null,category_status:null,filter_status:null,
          counts:{categories:null,filter_branches:null,resolved_features:null,resolved_specs:null,
            returned:null,matches:null,alternatives:null},
          eq_status:"not_captured",eq:[],ranking:[],truncated:false}),
      };
    },
  };
}
export type SearchTraceCapture=ReturnType<typeof createSearchTrace>;

export async function traceStage<T>(trace:SearchTraceCapture|undefined,stage:Stage,work:()=>Promise<T>):Promise<T> {
  const end=trace?.start(stage);
  try {
    const value=await work();
    end?.();
    return value;
  } catch(error) {
    end?.(true);
    throw error;
  }
}
