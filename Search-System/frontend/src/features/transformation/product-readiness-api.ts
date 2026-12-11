import {articleId,categoryId} from "../catalog/catalog-location.ts";
import {count,oneOf,readMonitoring,record} from "../monitoring/console-monitoring-client.ts";

export const readinessStates=["document_missing","embedding_missing","stale","ready"] as const;
export type ReadinessState=typeof readinessStates[number];

export async function readProductReadiness(signal:AbortSignal,state:ReadinessState,after:string|null,fetcher:typeof fetch=fetch) {
  const query=new URLSearchParams({state});
  if(after)query.set("after",after);
  const body=await readMonitoring(fetcher,`catalog/product-readiness?${query}`,signal);
  const model=body.model_status;
  if(oneOf(model,["not_configured","model_unavailable"]))return {kind:model};
  if(model!=="configured" || !record(body.counts) || !Array.isArray(body.items) || body.items.length>25 ||
    !record(body.actions) || typeof body.actions.documents!=="boolean" || typeof body.actions.embeddings!=="boolean")
    throw new Error("Invalid product readiness response");
  const counts=body.counts;
  const {document_missing,embedding_missing,stale,ready}=counts;
  if(!count(document_missing) || !count(embedding_missing) || !count(stale) || !count(ready))
    throw new Error("Invalid product readiness counts");
  const items=body.items.map((row:unknown)=>{
    if(!record(row) || !count(row.article_id) || !articleId.test(String(row.article_id)) ||
      typeof row.name_th!=="string" || !(row.name_en===null || typeof row.name_en==="string") ||
      typeof row.category_id!=="string" || !categoryId.test(row.category_id))
      throw new Error("Invalid product readiness row");
    return {id:String(row.article_id),nameTh:row.name_th,nameEn:row.name_en,category:row.category_id};
  });
  const next=body.next_after;
  if(next!==null && (!count(next) || String(next)!==items.at(-1)?.id))
    throw new Error("Invalid product readiness cursor");
  return {kind:"configured" as const,counts:{document_missing,embedding_missing,stale,ready},
    actions:{documents:body.actions.documents,embeddings:body.actions.embeddings},
    items,nextAfter:next===null?null:String(next)};
}
