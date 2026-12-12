import {articleId} from "../catalog/catalog-location.ts";
import {count,oneOf,readMonitoring,record} from "../monitoring/console-monitoring-client.ts";

export const readinessStates=["document_missing","embedding_missing","stale","ready"] as const;
export type ReadinessState=typeof readinessStates[number];

export async function readProjectEmbeddingCandidates(signal:AbortSignal,after:string|null=null,limit=1) {
  const query=new URLSearchParams({limit:String(limit)});
  if(after)query.set("after",after);
  const body=await readMonitoring(fetch,`catalog/project-embedding-candidates?${query}`,signal);
  const {project,total,ids,next_after:next}=body;
  if(typeof project!=="boolean" || !(total===null || count(total)) || !Array.isArray(ids) || ids.length>limit ||
    !ids.every(id=>count(id) && articleId.test(String(id))) ||
    !(next===null || count(next) && next===ids.at(-1)))throw new Error("Invalid project embedding candidates");
  return {project,total,ids:ids as number[],next:next===null?null:String(next)};
}

export async function readProductReadiness(signal:AbortSignal,state:ReadinessState,after:string|null,
  {limit=25,fetcher=fetch}:{limit?:number;fetcher?:typeof fetch}={},
) {
  const query=new URLSearchParams({state,limit:String(limit)});
  if(after)query.set("after",after);
  const body=await readMonitoring(fetcher,`catalog/product-readiness?${query}`,signal);
  const model=body.model_status;
  if(oneOf(model,["not_configured","model_unavailable"]))return {kind:model};
  if(model!=="configured" || !record(body.counts) || !Array.isArray(body.items) || body.items.length>limit ||
    !record(body.actions) || typeof body.actions.embeddings!=="boolean")
    throw new Error("Invalid product readiness response");
  const counts=body.counts;
  const {document_missing,embedding_missing,stale,ready}=counts;
  if(!count(document_missing) || !count(embedding_missing) || !count(stale) || !count(ready))
    throw new Error("Invalid product readiness counts");
  const items=body.items.map((row:unknown)=>{
    if(!record(row) || !count(row.article_id) || !articleId.test(String(row.article_id)))
      throw new Error("Invalid product readiness row");
    return row.article_id;
  });
  const next=body.next_after;
  if(next!==null && (!count(next) || next!==items.at(-1)))
    throw new Error("Invalid product readiness cursor");
  return {kind:"configured" as const,counts:{document_missing,embedding_missing,stale,ready},
    actions:{embeddings:body.actions.embeddings},
    items,nextAfter:next===null?null:String(next)};
}
