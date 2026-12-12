import {ConsoleAuthError,consoleApiPrefix} from "../auth/console-auth-api.ts";
import {articleId,categoryId} from "../catalog/catalog-location.ts";
import {count,oneOf,readMonitoring,record,timestamp,type JsonObject} from "../monitoring/console-monitoring-client.ts";

export const priceFileLimit=16_384;
const pricePattern=/^(?:0|[1-9][0-9]{0,11})\.[0-9]{2}$/;
const previewTokenPattern=/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/;
const sha=/^[0-9a-f]{64}$/;
const documentFields=["keyword_text","embedding_text","content_hash","template_version"] as const;
const states=["new","changed","unchanged"] as const;
type Mode="sync"|"transform";
type PriceItem={article_id:number;category_id:string;price:string};
type PriceFile={version:1;items:PriceItem[]};
type PriceChange=PriceItem & {previous_price:string};
type PreviewBase={token:string;expiresAt:string;requestId:string};
type ApplyResult={changed:number;requestId:string;replayed:boolean};
type Document=Record<typeof documentFields[number],string>;

const matches=(value:unknown,pattern:RegExp):value is string=>typeof value==="string" && pattern.test(value);
const boundedArticle=(value:unknown):value is number=>count(value) && articleId.test(String(value));
const strings=(value:unknown,max:number):value is string[]=>
  Array.isArray(value) && value.length<=max && value.every(item=>typeof item==="string");

function priceItem(value:unknown):PriceItem|null {
  if(!record(value) || !boundedArticle(value.article_id) || !matches(value.category_id,categoryId) || !matches(value.price,pricePattern))
    return null;
  return {article_id:value.article_id,category_id:value.category_id,price:value.price};
}

export function parsePriceFile(source:string):PriceFile|null {
  if(source.length>priceFileLimit || new TextEncoder().encode(source).length>priceFileLimit)return null;
  try {
    const value:unknown=JSON.parse(source.replace(/^\uFEFF/,""));
    if(!record(value) || value.version!==1 || Object.keys(value).length!==2 ||
      !Array.isArray(value.items) || value.items.length<1 || value.items.length>100)return null;
    const items:PriceItem[]=[];
    const seen=new Set<number>();
    for(const input of value.items){
      const item=priceItem(input);
      if(!item || Object.keys(input).length!==3 || seen.has(item.article_id))return null;
      seen.add(item.article_id);
      items.push(item);
    }
    return {version:1,items};
  } catch {return null;}
}

function previewDetails(body:JsonObject,requestId:string):PreviewBase {
  if(!matches(body.preview_token,previewTokenPattern) || body.preview_token.length>25_000 || !timestamp(body.expires_at))
    throw new Error("Invalid preview");
  return {token:body.preview_token,expiresAt:body.expires_at,requestId};
}

function document(value:unknown):Document {
  if(!record(value) || !matches(value.content_hash,sha) || typeof value.keyword_text!=="string" ||
    typeof value.embedding_text!=="string" || typeof value.template_version!=="string")throw new Error("Invalid document");
  return {keyword_text:value.keyword_text,embedding_text:value.embedding_text,content_hash:value.content_hash,
    template_version:value.template_version};
}

function transformItem(value:unknown) {
  if(!record(value) || !record(value.raw) || !boundedArticle(value.raw.article_id) ||
    !matches(value.raw.category_id,categoryId) || !oneOf(value.status,states) ||
    !Array.isArray(value.changed_fields) || !value.changed_fields.every(field=>oneOf(field,documentFields)))
    throw new Error("Invalid document preview item");
  const before=value.before===null?null:document(value.before);
  const output=document(value.output);
  const returnedFields=value.changed_fields;
  const changedFields=documentFields.filter(field=>before?.[field]!==output[field]);
  const expectedStatus=before===null?"new":changedFields.length?"changed":"unchanged";
  if(value.status!==expectedStatus || changedFields.length!==returnedFields.length ||
    !changedFields.every(field=>returnedFields.includes(field)))throw new Error("Inconsistent document diff");
  return {id:value.raw.article_id,categoryId:value.raw.category_id,raw:value.raw,before,output,changedFields,status:value.status};
}

function mapping(value:unknown) {
  if(!record(value) || !strings(value.embedding_fields,25) || !strings(value.keyword_only_fields,25) ||
    value.alias_source!=="catalog_category" || value.administrator_alias_source!=="administrator")throw new Error("Invalid mapping");
  return {embeddingFields:value.embedding_fields,keywordOnlyFields:value.keyword_only_fields};
}

export class TransformationError extends Error {
  readonly reason:"conflict"|"forbidden"|"rejected"|"unavailable";
  constructor(reason:TransformationError["reason"]){
    super(reason);
    this.reason=reason;
  }
}

export function createConsoleTransformationApi(fetcher:typeof fetch=fetch) {
  async function post(mode:Mode,action:"preview"|"apply",payload:unknown,csrf:string,signal:AbortSignal) {
    const path=mode==="sync"?"sync/prices":"transform/documents";
    const response=await fetcher(`${consoleApiPrefix}/${path}/${action}`,{
      method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",
      headers:{accept:"application/json","content-type":"application/json","x-csrf-token":csrf},
      body:JSON.stringify(payload),signal:AbortSignal.any([signal,AbortSignal.timeout(15_000)]),
    });
    if(!/^application\/json(?:;|$)/i.test(response.headers.get("content-type")??""))throw new Error("Unexpected transformation response");
    const body:unknown=await response.json();
    const requestId=response.headers.get("x-request-id");
    if(!record(body) || body.version!=="1" || !requestId || requestId!==body.request_id)throw new Error("Uncorrelated transformation response");
    if(response.status===401 && body.status==="unauthorized")throw new ConsoleAuthError("unauthorized");
    if(response.status===403 && body.status==="forbidden")throw new TransformationError("forbidden");
    if(response.status===409 && body.status==="preview_conflict")throw new TransformationError("conflict");
    if(response.status===400 && body.status==="invalid_request")throw new TransformationError("rejected");
    if(response.status===503 && body.status==="console_unavailable")throw new TransformationError("unavailable");
    if(response.status!==200 || body.status!=="ok")throw new Error("Invalid transformation response");
    return {body,requestId};
  }
  return {
    async documentCandidates(signal:AbortSignal,after:number|null=null,limit=10) {
      const query=new URLSearchParams({limit:String(limit)});
      if(after!==null)query.set("after",String(after));
      const body=await readMonitoring(fetcher,`transform/documents/candidates?${query}`,signal);
      const {template,total,ids,next_after:next,background}=body;
      if(!(template===null || oneOf(template,["demo","project"])) || !count(total) ||
        !Array.isArray(ids) || ids.length>limit || !ids.every(boundedArticle) ||
        !(next===null || boundedArticle(next) && next===ids.at(-1)))
        throw new Error("Invalid document candidates");
      return {template,total,ids,next,background:background===true};
    },
    async documentHistory(signal:AbortSignal) {
      const body=await readMonitoring(fetcher,"transform/documents/history",signal);
      if(!Array.isArray(body.items) || body.items.length>20)throw new Error("Invalid document history");
      return body.items.map((item:unknown)=>{
        if(!record(item) || typeof item.run_id!=="string" || !count(item.changed) || !item.changed || !timestamp(item.updated_at))
          throw new Error("Invalid document history row");
        return {id:item.run_id,changed:item.changed,updatedAt:item.updated_at};
      });
    },
    async previewPrices(input:PriceFile,csrf:string,signal:AbortSignal) {
      const {body,requestId}=await post("sync","preview",input,csrf,signal);
      if(!Array.isArray(body.changes) || body.changes.length!==input.items.length)throw new Error("Invalid price preview");
      const changes:PriceChange[]=body.changes.map((value,index)=>{
        const item=priceItem(value),expected=input.items[index]!;
        if(!item || !record(value) || !matches(value.previous_price,pricePattern) ||
          item.article_id!==expected.article_id || item.category_id!==expected.category_id || item.price!==expected.price)
          throw new Error("Mismatched price preview");
        return {...item,previous_price:value.previous_price};
      });
      return {...previewDetails(body,requestId),changes,changed:changes.filter(item=>item.price!==item.previous_price).length};
    },
    async previewDocuments(ids:number[],csrf:string,signal:AbortSignal,onlyMissing=false,runId?:string) {
      const {body,requestId}=await post("transform","preview",{
        article_ids:ids,...(onlyMissing?{only_missing:true}:{}),...(runId?{run_id:runId}:{}),
      },csrf,signal);
      if(!Array.isArray(body.items) || body.items.length!==ids.length)throw new Error("Invalid document preview");
      const items=body.items.map(transformItem);
      const returned=new Set(items.map(item=>item.id));
      if(returned.size!==ids.length || ids.some(id=>!returned.has(id)))throw new Error("Mismatched document preview");
      return {...previewDetails(body,requestId),mapping:mapping(body.mapping),items,
        changed:items.filter(item=>item.status!=="unchanged").length};
    },
    async apply(mode:Mode,review:PreviewBase & {changed:number},csrf:string,signal:AbortSignal):Promise<ApplyResult> {
      if(!count(review.changed) || review.changed<1 || !previewTokenPattern.test(review.token) ||
        !timestamp(review.expiresAt) || Date.parse(review.expiresAt)<=Date.now())throw new TransformationError("conflict");
      const {body,requestId}=await post(mode,"apply",{preview_token:review.token},csrf,signal);
      if(!count(body.changed) || (body.changed!==review.changed && !(mode==="transform" && body.changed===0)) ||
        (mode==="sync" && typeof body.replayed!=="boolean"))throw new Error("Invalid apply response");
      return {changed:body.changed,requestId,replayed:mode==="sync" && body.replayed===true};
    },
  };
}

export type PricePreview=Awaited<ReturnType<ReturnType<typeof createConsoleTransformationApi>["previewPrices"]>>;
