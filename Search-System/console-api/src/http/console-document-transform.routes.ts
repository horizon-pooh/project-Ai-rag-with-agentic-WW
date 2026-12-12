import type {FastifyPluginAsync,FastifyRequest} from "fastify";
import {articleId,categoryId,nullable,objectSchema,scalar} from "../../../shared/src/schemas/contract-schema.helpers.js";
import {consoleEnvelope} from "../schemas/console-telemetry.schema.js";
import {DocumentTransformConflict,type DocumentTransformRepository} from "../repositories/console-document-transform.repository.js";
import {documentMapping,documentTextLimit,InvalidTransformSelection} from "../services/demo-product-document.js";
import {validCsrf} from "../services/console-credentials.js";
import {createConsolePreviewToken,previewLifetimeMs,previewTokenSchema} from "../services/console-preview-token.js";

const text={type:"string",maxLength:documentTextLimit};
const texts={type:"array",items:text};
const doc=objectSchema({
  keyword_text:text,embedding_text:text,content_hash:{type:"string",pattern:"^[a-f0-9]{64}$"},template_version:text,
});
const raw=objectSchema({
  article_id:articleId,category_id:categoryId,category:text,name_th:text,name_en:nullable(text),brand:text,model:text,series:nullable(text),
  description:nullable(text),price:{type:"number"},category_aliases:texts,administrator_aliases:texts,
  specifications:{type:"array",items:objectSchema({id:text,name:text,value:nullable(scalar),unit:nullable(text)})},
  features:{type:"array",items:objectSchema({id:text,name:text,detail:text})},
});
const envelope={...consoleEnvelope,status:{const:"ok"}};
const uuid={type:"string",format:"uuid"};
const errors=Object.fromEntries([400,401,403,409,413,415,503].map(code=>[code,objectSchema({
  ...consoleEnvelope,status:{enum:["invalid_request","unauthorized","forbidden","preview_conflict","console_unavailable"]},
})]));
type Preview={ids:number[];beforeFingerprint:string;outputFingerprint:string;expiresAt:number;runId?:string};

export const consoleDocumentTransformPlugin:FastifyPluginAsync<{
  documentTransform?:DocumentTransformRepository;
  documentBatchEnabled?:boolean;
  origin:string;
  authorize:(request:FastifyRequest)=>Promise<{token:string}|null>;
}>=async(app,{documentTransform,documentBatchEnabled,origin,authorize})=>{
  const tokens=createConsolePreviewToken<Preview>();
  const sessions=new WeakMap<FastifyRequest,string>();
  const envelopeFor=(request:FastifyRequest,status:string)=>({version:"1",request_id:request.id,status});

  app.addHook("onRequest",async(request,reply)=>{
    if(request.method==="POST" && request.headers.origin!==origin)return reply.code(403).send(envelopeFor(request,"forbidden"));
    const auth=await authorize(request);
    if(!auth)return reply.code(401).send(envelopeFor(request,"unauthorized"));
    if(request.method==="GET")return;
    if(!validCsrf(request.headers["x-csrf-token"],auth.token))return reply.code(403).send(envelopeFor(request,"forbidden"));
    sessions.set(request,auth.token);
    if(!documentTransform)return reply.code(503).send(envelopeFor(request,"console_unavailable"));
  });

  app.get<{Querystring:{after?:string;limit?:string}}>("/candidates",{schema:{
    querystring:objectSchema({after:{type:"string",pattern:"^1[0-9]{5}$"},limit:{type:"string",pattern:"^(?:[1-9]|10)$"}},[]),
    response:{200:objectSchema({...envelope,template:nullable({enum:["demo","project"]}),
      total:{type:"integer",minimum:0},ids:{type:"array",items:articleId},next_after:nullable(articleId),background:{type:"boolean"}}),...errors},
  }},async(request,reply)=>{
    const {after="99999",limit="10"}=request.query;
    const result=await documentTransform?.candidates(Number(after),Number(limit));
    return reply.send({...envelopeFor(request,"ok"),template:documentTransform?.template??null,background:!!documentBatchEnabled,
      ...(result??{total:0,ids:[],next_after:null})});
  });
  app.get("/history",{schema:{
    querystring:objectSchema({}),
    response:{200:objectSchema({...envelope,items:{type:"array",items:objectSchema({run_id:uuid,
      changed:{type:"integer",minimum:1},updated_at:{type:"string",format:"date-time"}})}}),...errors},
  }},async(request,reply)=>{
    const items=documentTransform?.template==="project"?await documentTransform.history():[];
    return reply.send({...envelopeFor(request,"ok"),items});
  });
  app.post<{Body:{article_ids:number[];only_missing?:boolean;run_id?:string}}>("/preview",{bodyLimit:1024,schema:{
    querystring:objectSchema({}),
    body:objectSchema({article_ids:{type:"array",minItems:1,maxItems:10,uniqueItems:true,items:articleId},
      only_missing:{type:"boolean"},run_id:uuid},["article_ids"]),
    response:{200:objectSchema({...envelope,preview_token:previewTokenSchema,expires_at:{type:"string",format:"date-time"},
      mapping:objectSchema({embedding_fields:texts,keyword_only_fields:texts,alias_source:{const:documentMapping.alias_source},
        administrator_alias_source:{const:documentMapping.administrator_alias_source}}),
      items:{type:"array",items:objectSchema({
        raw,output:doc,before:nullable(doc),changed_fields:texts,status:{enum:["new","changed","unchanged"]},
      })},
    }),...errors},
  }},async(request,reply)=>{
    try {
      const {beforeFingerprint,outputFingerprint,items,mapping}=await documentTransform!.preview(request.body.article_ids);
      if(request.body.only_missing && items.some(item=>item.before?.embedding_text.trim()))
        return reply.code(409).send(envelopeFor(request,"preview_conflict"));
      const expiresAt=Date.now()+previewLifetimeMs;
      const ids=items.map(item=>item.raw.article_id);
      return reply.send({...envelopeFor(request,"ok"),items,mapping,expires_at:new Date(expiresAt).toISOString(),
        preview_token:tokens.seal(sessions.get(request)!,{ids,beforeFingerprint,outputFingerprint,expiresAt,runId:request.body.run_id})});
    } catch(error) {
      if(error instanceof InvalidTransformSelection)return reply.code(400).send(envelopeFor(request,"invalid_request"));
      throw error;
    }
  });

  app.post<{Body:{preview_token:string}}>("/apply",{bodyLimit:26_000,schema:{
    querystring:objectSchema({}),body:objectSchema({preview_token:previewTokenSchema}),
    response:{200:objectSchema({...envelope,changed:{type:"integer",minimum:0,maximum:10}}),...errors},
  }},async(request,reply)=>{
    const preview=tokens.open(sessions.get(request)!,request.body.preview_token);
    if(!preview)return reply.code(409).send(envelopeFor(request,"preview_conflict"));
    try {
      const result=await documentTransform!.apply(preview.ids,preview.beforeFingerprint,preview.outputFingerprint,
        {requestId:request.id,runId:preview.runId??request.id});
      return reply.send({...envelopeFor(request,"ok"),...result});
    } catch(error) {
      if(error instanceof DocumentTransformConflict || error instanceof InvalidTransformSelection)
        return reply.code(409).send(envelopeFor(request,"preview_conflict"));
      throw error;
    }
  });
};
