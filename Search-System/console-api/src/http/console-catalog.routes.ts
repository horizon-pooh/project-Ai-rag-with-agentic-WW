import type {FastifyPluginAsync,FastifyReply,FastifyRequest} from "fastify";
import type {ConsoleCatalogReader} from "../repositories/console-catalog.repository.js";
import type {SearchExecution} from "../../../shared/src/runtime/search-deadline.js";
import {databaseErrorCode} from "../../../shared/src/database/postgres.js";
import type {ProductReadinessState} from "../../../shared/src/types/catalog-read.types.js";
import {
  catalogCategoryParams,catalogCategoryResponse,catalogDocumentResponse,catalogEmbeddingResponse,
  catalogEmptyQuery,catalogErrors,catalogProductParams,catalogProductResponse,categoryListQuery,
  categoryListResponse,productListQuery,productListResponse,productReadinessQuery,productReadinessResponse,
  projectEmbeddingCandidatesQuery,projectEmbeddingCandidatesResponse,
} from "../schemas/console-catalog.schema.js";
import {executeSearchRequest} from "../../../search-api/src/http/search-execution.js";

type ProductsQuery={q?:string;category_id?:string;include_descendants?:"true"|"false";brand_id?:string;
  min_price?:string;max_price?:string;after?:string;limit?:string};
type CategoriesQuery={q?:string;parent_id?:string;after?:string;limit?:string};
const envelope=(request:FastifyRequest,status:string)=>({version:"1",request_id:request.id,status});
export const consoleCatalogPlugin:FastifyPluginAsync<{
  reader?:ConsoleCatalogReader;authorize:(request:FastifyRequest)=>Promise<{token:string}|null>;deadlineMs:number;
  actions:{documents:boolean;embeddings:boolean};
  projectDocuments?:boolean;
}>=async(app,{reader,authorize,deadlineMs,actions,projectDocuments})=>{
  app.addHook("onRequest",async(request,reply)=>{
    if(!await authorize(request))return reply.code(401).send(envelope(request,"unauthorized"));
  });

  async function respond(request:FastifyRequest,reply:FastifyReply,work:(db:ConsoleCatalogReader,execution:SearchExecution)=>Promise<object|null>){
    if(!reader)return reply.code(503).send(envelope(request,"catalog_unavailable"));
    try {
      const result=await executeSearchRequest(reply,deadlineMs,execution=>work(reader,execution));
      if(result===undefined)return;
      if(result===null)return reply.code(404).send(envelope(request,"not_found"));
      return reply.send({...envelope(request,"ok"),...result});
    } catch(error) {
      request.log.error({code:databaseErrorCode(error)},"Console catalog read failed");
      return reply.code(503).send(envelope(request,"catalog_unavailable"));
    }
  }

  app.get<{Querystring:ProductsQuery}>("/products",{schema:{querystring:productListQuery,
    response:{200:productListResponse,...catalogErrors}}},async(request,reply)=>{
    const {limit,after,include_descendants,...filters}=request.query;
    if((include_descendants==="true" && !filters.category_id) ||
      (filters.min_price!==undefined && filters.max_price!==undefined && Number(filters.min_price)>Number(filters.max_price)))
      return reply.code(400).send(envelope(request,"invalid_request"));
    return respond(request,reply,(db,execution)=>db.products({...filters,q:filters.q?.trim(),
      after:after===undefined?undefined:Number(after),limit:Number(limit??25),include_descendants:include_descendants==="true"},execution));
  });

  app.get<{Querystring:CategoriesQuery}>("/categories",{schema:{querystring:categoryListQuery,
    response:{200:categoryListResponse,...catalogErrors}}},(request,reply)=>
    respond(request,reply,(db,execution)=>db.categories({...request.query,q:request.query.q?.trim(),limit:Number(request.query.limit??25)},execution)));

  app.get<{Querystring:{state?:ProductReadinessState;after?:string;limit?:string}}>("/product-readiness",{
    schema:{querystring:productReadinessQuery,response:{200:productReadinessResponse,...catalogErrors}},
  },(request,reply)=>{
    const {state="document_missing",after="99999",limit="25"}=request.query;
    return respond(request,reply,async(db,execution)=>({
      ...await db.productReadiness(state,Number(after),Number(limit),execution),actions,
    }));
  });

  app.get<{Querystring:{after?:string;limit?:string}}>("/project-embedding-candidates",{schema:{
    querystring:projectEmbeddingCandidatesQuery,response:{200:projectEmbeddingCandidatesResponse,...catalogErrors},
  }},(request,reply)=>{
    const {after="99999",limit="10"}=request.query;
    return respond(request,reply,async(db,execution)=>projectDocuments?
      {project:true,...await db.projectEmbeddingCandidates(Number(after),Number(limit),execution)}:
      {project:false,total:null,ids:[],next_after:null});
  });
  app.get<{Params:{article_id:string}}>("/products/:article_id",{schema:{params:catalogProductParams,querystring:catalogEmptyQuery,
    response:{200:catalogProductResponse,...catalogErrors}}},(request,reply)=>respond(request,reply,async(db,execution)=>{
      const item=await db.product(Number(request.params.article_id),execution);
      return item?{item}:null;
    }));
  app.get<{Params:{category_id:string}}>("/categories/:category_id",{schema:{params:catalogCategoryParams,querystring:catalogEmptyQuery,
    response:{200:catalogCategoryResponse,...catalogErrors}}},(request,reply)=>respond(request,reply,async(db,execution)=>{
      const item=await db.category(request.params.category_id,execution);
      return item?{item}:null;
    }));

  for(const [kind,path,param,params] of [
    ["product","products","article_id",catalogProductParams],["category","categories","category_id",catalogCategoryParams],
  ] as const) {
    app.get<{Params:Record<typeof param,string>}>(`/${path}/:${param}/document`,{schema:{params,querystring:catalogEmptyQuery,
      response:{200:catalogDocumentResponse,...catalogErrors}}},(request,reply)=>
      respond(request,reply,(db,execution)=>db.document(kind,request.params[param],execution)));
    app.get<{Params:Record<typeof param,string>}>(`/${path}/:${param}/embedding`,{schema:{params,querystring:catalogEmptyQuery,
      response:{200:catalogEmbeddingResponse,...catalogErrors}}},(request,reply)=>
      respond(request,reply,(db,execution)=>db.embedding(kind,request.params[param],execution)));
  }
};
