import {Ajv} from "ajv";
import {createHash} from "node:crypto";
import {validateToolSearchResponse} from "../../../shared/src/validation/tool-search.validation.js";
import type {ToolSearchResponse,ToolSearchRequest,AppliedFilter} from "../../../shared/src/types/tool-search.types.js";
export interface EvaluationCase {
 id:string;tags:string[];split:"development"|"holdout";request:ToolSearchRequest;
 expected:{status:ToolSearchResponse["status"];category_ids?:string[];strict_ids?:number[];top_ids?:number[];
  applied?:Array<Pick<AppliedFilter,"path"|"resolved_id"|"value"|"unit"> & Partial<Pick<AppliedFilter,"category_id"|"op">>>;unapplied_paths?:string[];issue_paths?:string[];
  category_suggestions?:{path:"/query"|"/filters/category_query";relevant_ids:string[]};
  ranking?:{complete:boolean;grades:Record<string,number>}};
}
export interface EvaluationSuite {version:1;id:string;target:"fixture"|"catalogue";corpus_id:string;label_source:string;reviewed_by:string;
 forbidden_articles:number[];cases:EvaluationCase[]}
const obj=(properties:Record<string,unknown>,required=Object.keys(properties))=>({type:"object",properties,required,additionalProperties:false});
const texts={type:"array",items:{type:"string",minLength:1,maxLength:200},uniqueItems:true,maxItems:2000};
const ids={type:"array",items:{type:"integer",minimum:100000,maximum:199999},uniqueItems:true,maxItems:100};
const value={anyOf:[{type:"string",maxLength:2000},{type:"number"},{type:"boolean"},{type:"null"},{type:"array",items:{anyOf:[{type:"string"},{type:"number"},{type:"boolean"}]},maxItems:100}]};
const expectation=obj({status:{enum:["ok","no_matches","needs_clarification","constraint_conflict","invalid_request","search_unavailable"]},
 category_ids:texts,strict_ids:ids,top_ids:ids,applied:{type:"array",maxItems:100,items:obj({path:{type:"string",maxLength:200},resolved_id:{type:["string","null"]},value,unit:{type:["string","null"]},category_id:{type:["string","null"]},op:{enum:["eq","gte","lte","in"]}},["path","resolved_id","value","unit"])},
  unapplied_paths:texts,issue_paths:texts,ranking:obj({complete:{type:"boolean"},grades:{type:"object",maxProperties:1000,propertyNames:{pattern:"^1[0-9]{5}$"},additionalProperties:{type:"integer",minimum:0,maximum:3}}}),
  category_suggestions:obj({path:{enum:["/query","/filters/category_query"]},relevant_ids:{
    type:"array",minItems:1,maxItems:8,uniqueItems:true,items:{type:"string",pattern:"^[A-Z]{2}[0-9]{4}$"},
  }})},["status"]);
const schema=obj({version:{const:1},id:{type:"string",pattern:"^[A-Za-z0-9_.-]{1,80}$"},target:{enum:["fixture","catalogue"]},
 corpus_id:{type:"string",minLength:1,maxLength:200},label_source:{type:"string",minLength:1,maxLength:1000},reviewed_by:{type:"string",minLength:1,maxLength:200},
 forbidden_articles:ids,cases:{type:"array",minItems:1,maxItems:500,items:obj({id:{type:"string",pattern:"^[A-Za-z0-9_.-]{1,80}$"},tags:texts,split:{enum:["development","holdout"]},request:{type:"object"},expected:expectation})}});
const valid=new Ajv({strict:true,strictNumbers:true,allowUnionTypes:true}).compile(schema);
const canonical=(value:unknown):unknown=>Array.isArray(value)?value.map(canonical):value && typeof value==="object"?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)])):value;
export function parseEvaluationSuite(raw:unknown):EvaluationSuite {
 if(!valid(raw))throw new Error("Invalid evaluation suite");
 const suite=structuredClone(raw) as unknown as EvaluationSuite;
 if(new Set(suite.cases.map(c=>c.id)).size!==suite.cases.length)throw new Error("Duplicate case ID");
 if(new Set(suite.cases.map(c=>JSON.stringify(canonical(c.request)))).size!==suite.cases.length)throw new Error("Duplicate request");
  if(suite.cases.some(c=>!c.tags.length || (c.expected.ranking && (!Object.keys(c.expected.ranking.grades).length || !Object.values(c.expected.ranking.grades).some(v=>v>0)))))throw new Error("Missing evaluation labels");
  if(suite.cases.some(c=>c.expected.category_suggestions && c.expected.status!=="needs_clarification"))
    throw new Error("Category suggestions require a clarification case");
 return suite;
}
export const suiteHash=(suite:EvaluationSuite)=>createHash("sha256").update(JSON.stringify(suite)).digest("hex");
const sorted=(v:unknown[])=>v.map(x=>JSON.stringify(x)).sort();
const sameSet=(a:unknown[],b:unknown[])=>JSON.stringify(sorted(a))===JSON.stringify(sorted(b));
export function rankingMetrics(ids:number[],grades:Record<string,number>,k=5) {
 const top=ids.slice(0,k),positive=Object.values(grades).filter(g=>g>0).length;
 const dcg=(g:number[])=>g.reduce((s,x,i)=>s+(2**x-1)/Math.log2(i+2),0);
 const ideal=dcg(Object.values(grades).sort((a,b)=>b-a).slice(0,k));
 const unjudged=top.filter(id=>!(String(id) in grades)).length;
 if(unjudged || !positive || !ideal)return {precision_at_k:null,recall_at_k:null,mrr_at_k:null,ndcg_at_k:null,unjudged};
 const relevant=top.filter(id=>grades[String(id)]!>0).length,first=top.findIndex(id=>grades[String(id)]!>0);
 return {precision_at_k:relevant/k,recall_at_k:relevant/positive,mrr_at_k:first<0?0:1/(first+1),ndcg_at_k:dcg(top.map(id=>grades[String(id)]!))/ideal,unjudged};
}
export interface CaseScore {
 id:string;tags:string[];split:EvaluationCase["split"];status:string;passed:boolean;failures:string[];
 category:{tp:number;predicted:number;expected:number;exact:boolean}|null;
 filter_correct:number;filter_total:number;strict_set_exact:boolean|null;ranking:ReturnType<typeof rankingMetrics>|null;
  semantic_available:boolean;warning_codes:string[];articles:number[];strict_articles:number[];
  resolved_categories:string[];
  category_selector:"mixed"|"id"|"label"|"query_text"|"none";
  category_semantic:"selected"|"suggested"|"unavailable"|null;
  clarification_expected:boolean;
  category_suggestions:{returned:number;hits:number;expected:number}|null;
}

function categorySelector(request:ToolSearchRequest):CaseScore["category_selector"] {
  const ids=request.filters?.category_ids,names=request.filters?.category_query;
  if(Array.isArray(ids) && ids.length)return names?"mixed":"id";
  if(typeof names==="string" && names.trim())return /^[A-Z]{2}[0-9]{4}$/i.test(names.trim())?"id":"label";
  return typeof request.query==="string" && request.query.trim()?"query_text":"none";
}

export function scoreCase(c:EvaluationCase,response:unknown,forbidden:number[]=[],k=5):CaseScore {
 const failures:string[]=[];
  const base:CaseScore={id:c.id,tags:c.tags,split:c.split,status:"invalid_response",passed:false,failures,category:c.expected.category_ids?{tp:0,predicted:0,expected:c.expected.category_ids.length,exact:false}:null,filter_correct:0,filter_total:(c.expected.applied?.length??0)+(c.expected.unapplied_paths?.length??0)+(c.expected.issue_paths?.length??0),strict_set_exact:c.expected.strict_ids?false:null,ranking:null,semantic_available:false,warning_codes:[],articles:[],strict_articles:[],
   resolved_categories:[],category_selector:categorySelector(c.request),category_semantic:null,
   clarification_expected:c.expected.status==="needs_clarification",category_suggestions:null};
  const suggestion=c.expected.category_suggestions;
  base.category_suggestions=suggestion?{returned:0,hits:0,expected:suggestion.relevant_ids.length}:null;
  if(!validateToolSearchResponse(response).valid){failures.push("response_contract");return base;}
 const r=response as ToolSearchResponse;base.status=r.status;if(r.status!==c.expected.status)failures.push("status");
 const success=r.status==="ok" || r.status==="no_matches";
 if(success){base.semantic_available=r.semantic_available;base.warning_codes=r.warnings.map(w=>w.code);base.articles=r.results.map(x=>x.product.article_id);base.strict_articles=r.results.filter(x=>x.match_type==="matches_applied_filters").map(x=>x.product.article_id);
  if(base.articles.some(id=>forbidden.includes(id)))failures.push("forbidden_article");
 }
  const actualCategories=success?r.resolved_categories:[];
  base.resolved_categories=actualCategories;
  if(base.warning_codes.includes("category_semantic_scope_selected"))base.category_semantic="selected";
  else if(base.warning_codes.some(code=>code.startsWith("category_semantic_") && code!=="category_semantic_candidates"))
   base.category_semantic="unavailable";
  if(r.status==="needs_clarification"){
   const categoryIssues=r.clarifications.filter(issue=>issue.path==="/query" || issue.path==="/filters/category_query");
   if(categoryIssues.some(issue=>issue.candidates.length>0 &&
     ["semantic_candidates_require_confirmation","semantic_anchor_ambiguity"].includes(issue.reason)))base.category_semantic="suggested";
   else if(categoryIssues.some(issue=>issue.reason.startsWith("category_semantic_")))base.category_semantic="unavailable";
   if(suggestion){
    const ids=[...new Set(categoryIssues.filter(issue=>issue.path===suggestion.path)
     .flatMap(issue=>issue.candidates.map(candidate=>candidate.id)))].slice(0,k);
    base.category_suggestions={returned:ids.length,hits:ids.filter(id=>suggestion.relevant_ids.includes(id)).length,
     expected:suggestion.relevant_ids.length};
   }
  }
 if(c.expected.category_ids){const e=c.expected.category_ids,p=actualCategories;base.category={tp:p.filter(x=>e.includes(x)).length,predicted:p.length,expected:e.length,exact:sameSet(p,e)};if(!base.category.exact)failures.push("category_scope");}
 if(c.expected.strict_ids){base.strict_set_exact=sameSet(base.strict_articles,c.expected.strict_ids);if(!base.strict_set_exact)failures.push("strict_set");}
 if(c.expected.top_ids && JSON.stringify(base.articles.slice(0,c.expected.top_ids.length))!==JSON.stringify(c.expected.top_ids))failures.push("top_order");
 for(const expected of c.expected.applied??[]){if(success && r.applied_filters.some(f=>JSON.stringify([f.path,f.resolved_id,f.value,f.unit])===JSON.stringify([expected.path,expected.resolved_id,expected.value,expected.unit])&&(expected.category_id===undefined||f.category_id===expected.category_id)&&(expected.op===undefined||f.op===expected.op)))base.filter_correct++;else failures.push("applied:"+expected.path);}
 for(const path of c.expected.unapplied_paths??[]){if(success && r.unapplied_filters.some(f=>f.path===path))base.filter_correct++;else failures.push("unapplied:"+path);}
 const issues=success?[]:r.status==="needs_clarification"?r.clarifications:"issues" in r?r.issues:[];
 for(const path of c.expected.issue_paths??[]){if(issues.some(f=>f.path===path))base.filter_correct++;else failures.push("issue:"+path);}
 if(c.expected.ranking?.complete && success && (c.request.page??1)===1 && (c.request.limit??5)>=k)base.ranking=rankingMetrics(base.articles,c.expected.ranking.grades,k);
 base.passed=failures.length===0;return base;
}
function aggregate(rows:CaseScore[]) {
 const cats=rows.flatMap(r=>r.category?[r.category]:[]),tp=cats.reduce((n,c)=>n+c.tp,0),pred=cats.reduce((n,c)=>n+c.predicted,0),expected=cats.reduce((n,c)=>n+c.expected,0);
 const filterTotal=rows.reduce((n,c)=>n+c.filter_total,0),filterCorrect=rows.reduce((n,c)=>n+c.filter_correct,0);
 const ranked=rows.flatMap(r=>r.ranking?.ndcg_at_k!==null && r.ranking?[r.ranking]:[]);
 const mean=(key:"precision_at_k"|"recall_at_k"|"mrr_at_k"|"ndcg_at_k")=>ranked.length?ranked.reduce((n,r)=>n+r[key]!,0)/ranked.length:null;
  const suggestions=rows.flatMap(r=>r.category_suggestions?[r.category_suggestions]:[]);
  const clarification=rows.filter(r=>r.clarification_expected);
  return {cases:rows.length,passed:rows.filter(r=>r.passed).length,execution_errors:rows.filter(r=>r.status==="execution_error").length,
 category:{cases:cats.length,exact:cats.filter(c=>c.exact).length,precision:pred?tp/pred:null,recall:expected?tp/expected:null},
 filters:{correct:filterCorrect,total:filterTotal,accuracy:filterTotal?filterCorrect/filterTotal:null},
 product_filters:{cases:rows.filter(r=>r.strict_set_exact!==null).length,exact:rows.filter(r=>r.strict_set_exact===true).length},
 ranking:{judged_cases:ranked.length,unjudged_results:rows.reduce((n,r)=>n+(r.ranking?.unjudged??0),0),precision_at_k:mean("precision_at_k"),recall_at_k:mean("recall_at_k"),mrr_at_k:mean("mrr_at_k"),ndcg_at_k:mean("ndcg_at_k")},
  semantic_used:rows.filter(r=>r.semantic_available).length,
  category_resolution:{
   clarification_cases:clarification.length,clarification_retained:clarification.filter(r=>r.status==="needs_clarification").length,
   unexpected_resolutions:clarification.filter(r=>r.status==="ok" || r.status==="no_matches").length,
   semantic_selections:rows.filter(r=>r.category_semantic==="selected").length,
   semantic_suggestions:rows.filter(r=>r.category_semantic==="suggested").length,
   semantic_unavailable:rows.filter(r=>r.category_semantic==="unavailable").length,
   suggestions:{labelled_cases:suggestions.length,returned_cases:suggestions.filter(s=>s.returned>0).length,
    hit_cases:suggestions.filter(s=>s.hits>0).length,mean_recall_at_k:suggestions.length?
     suggestions.reduce((sum,s)=>sum+s.hits/s.expected,0)/suggestions.length:null},
  }};
}

function grouped<T>(groups:readonly string[],rows:CaseScore[],matches:(row:CaseScore,key:string)=>boolean,
  summarize:(rows:CaseScore[])=>T) {
  return Object.fromEntries(groups.map(key=>[key,summarize(rows.filter(row=>matches(row,key)))]));
}

function pairRuns(base:CaseScore[],candidate:CaseScore[]) {
  const byId=new Map(candidate.map(row=>[row.id,row]));
  return base.flatMap(a=>{const b=byId.get(a.id);return b?[{a,b}]:[];});
}
type Pairs=ReturnType<typeof pairRuns>;

function productComparison(pairs:Pairs) {
  const eligible=pairs.filter(({a,b})=>a.ranking?.ndcg_at_k!=null && b.ranking?.ndcg_at_k!=null &&
   !a.semantic_available && b.semantic_available);
  const ranked=eligible.filter(({a,b})=>sameSet(a.resolved_categories,b.resolved_categories));
  return {paired_cases:pairs.length,hybrid_ranked_pairs:ranked.length,scope_mismatch_pairs:eligible.length-ranked.length,
   mean_ndcg_delta:ranked.length?ranked.reduce((n,{a,b})=>n+b.ranking!.ndcg_at_k!-a.ranking!.ndcg_at_k!,0)/ranked.length:null};
}

function categoryComparison(pairs:Pairs) {
  const scopes=pairs.filter(({a,b})=>a.category && b.category);
  const suggestions=pairs.filter(({a,b})=>a.category_suggestions && b.category_suggestions);
  return {paired_cases:pairs.length,scope_labelled_pairs:scopes.length,
   keyword_exact:scopes.filter(({a})=>a.category!.exact).length,category_exact:scopes.filter(({b})=>b.category!.exact).length,
   suggestion_labelled_pairs:suggestions.length,keyword_suggestion_hits:suggestions.filter(({a})=>a.category_suggestions!.hits>0).length,
   category_suggestion_hits:suggestions.filter(({b})=>b.category_suggestions!.hits>0).length};
}
export async function evaluateSuite(suite:EvaluationSuite,engines:Record<string,(request:ToolSearchRequest)=>Promise<unknown>>,options:{limit?:number;k?:number;split?:"development"|"holdout"|"all";deadlineMs?:number}={}) {
 const limit=options.limit??suite.cases.length,k=options.k??5,deadlineMs=options.deadlineMs??300000;
 if(!Number.isInteger(limit)||limit<1||limit>500||!Number.isInteger(k)||k<1||k>100||!Number.isInteger(deadlineMs)||deadlineMs<1||deadlineMs>3600000)throw new Error("Invalid evaluation bound");
 const cases=suite.cases.filter(c=>!options.split||options.split==="all"||c.split===options.split).slice(0,limit);
 const runs:Record<string,CaseScore[]>={};for(const name of Object.keys(engines))runs[name]=[];
 const started=performance.now();let stopped="complete";
 // แต่ละกรณีสลับเครื่องมือบนคำขอเดียวกัน ไม่ขนานโหลดฐานและโมเดล
 outer:for(const c of cases)for(const [name,engine] of Object.entries(engines)){
  if(performance.now()-started>=deadlineMs){stopped="budget";break outer;}
  try{runs[name]!.push(scoreCase(c,await engine(structuredClone(c.request)),suite.forbidden_articles,k));}
  catch{const failed=scoreCase(c,null,suite.forbidden_articles,k);failed.status="execution_error";failed.failures=["execution_error"];runs[name]!.push(failed);}
 }
  const entries=Object.entries(runs),splits=["development","holdout"];
  const tagsFor=(selected:EvaluationCase[])=>[...new Set(selected.flatMap(c=>c.tags))].sort();
  const tags=tagsFor(cases),tagsBySplit=Object.fromEntries(splits.map(split=>[split,tagsFor(cases.filter(c=>c.split===split))]));
  const productPairs=pairRuns(runs.keyword??[],runs.hybrid??[]);
  const categoryPairs=pairRuns(runs.keyword??[],runs.category??[]);
 return {version:1,suite_id:suite.id,suite_hash:suiteHash(suite),target:suite.target,corpus_id:suite.corpus_id,label_source:suite.label_source,reviewed_by:suite.reviewed_by,
 k,split:options.split??"all",selected_cases:cases.length,ranking_label_cases:cases.filter(c=>c.expected.ranking).length,stopped,
  runs:Object.fromEntries(entries.map(([name,rows])=>[name,{summary:aggregate(rows),
   by_split:{development:aggregate(rows.filter(r=>r.split==="development")),holdout:aggregate(rows.filter(r=>r.split==="holdout"))},
   by_tag:grouped(tags,rows,(r,tag)=>r.tags.includes(tag),aggregate),
   by_category_selector:grouped(["id","mixed","label","query_text","none"],rows,(r,key)=>r.category_selector===key,aggregate),
   by_split_and_tag:Object.fromEntries(splits.map(split=>[split,grouped(tagsBySplit[split]!,rows.filter(r=>r.split===split),
    (r,tag)=>r.tags.includes(tag),aggregate)])),cases:rows}])),
  comparison:{engines:entries.map(([n])=>n).filter(name=>name==="keyword"||name==="hybrid"),...productComparison(productPairs),
   by_split:Object.fromEntries(splits.map(split=>[split,productComparison(productPairs.filter(({a})=>a.split===split))]))},
  category_comparison:runs.category?{engines:["keyword","category"],...categoryComparison(categoryPairs),
   by_split:Object.fromEntries(splits.map(split=>[split,categoryComparison(categoryPairs.filter(({a})=>a.split===split))]))}:null,
  complete:stopped==="complete"&&cases.length>0&&entries.length>0&&entries.every(([,rows])=>rows.length===cases.length)};
}
