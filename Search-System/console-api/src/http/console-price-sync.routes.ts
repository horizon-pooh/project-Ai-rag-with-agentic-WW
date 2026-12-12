import {randomUUID} from "node:crypto";
import type {FastifyPluginAsync,FastifyRequest} from "fastify";
import {articleId,categoryId,objectSchema} from "../../../shared/src/schemas/contract-schema.helpers.js";
import {consoleEnvelope} from "../schemas/console-telemetry.schema.js";
import {InvalidPriceItems,PriceSyncConflict,type PriceChange,type PriceItem,type PriceSyncRepository} from
  "../repositories/console-price-sync.repository.js";
import {validCsrf} from "../services/console-credentials.js";
import {createConsolePreviewToken,previewLifetimeMs,previewTokenSchema} from "../services/console-preview-token.js";

const price={type:"string",pattern:"^(?:0|[1-9][0-9]{0,11})\\.[0-9]{2}$"};
const fields={article_id:articleId,category_id:categoryId,price};
const changesSchema={type:"array",minItems:1,maxItems:100,items:objectSchema({...fields,previous_price:price})};
const envelope={...consoleEnvelope,status:{const:"ok"}};
const errors=Object.fromEntries([400,401,403,409,413,415,503].map(code=>[code,objectSchema({
  ...consoleEnvelope,status:{enum:["invalid_request","unauthorized","forbidden","preview_conflict","console_unavailable"]},
})]));
type Preview={id:string;expiresAt:number;changes:PriceChange[]};

export const consolePriceSyncPlugin:FastifyPluginAsync<{
  priceSync?:PriceSyncRepository;
  origin:string;
  authorize:(request:FastifyRequest)=>Promise<{token:string}|null>;
}>=async(app,{priceSync,origin,authorize})=>{
  const tokens=createConsolePreviewToken<Preview>();
  const sessions=new WeakMap<FastifyRequest,string>();
  const envelopeFor=(request:FastifyRequest,status:string)=>({version:"1",request_id:request.id,status});

  app.addHook("onRequest",async(request,reply)=>{
    if(request.headers.origin!==origin)return reply.code(403).send(envelopeFor(request,"forbidden"));
    const auth=await authorize(request);
    if(!auth)return reply.code(401).send(envelopeFor(request,"unauthorized"));
    if(!validCsrf(request.headers["x-csrf-token"],auth.token))return reply.code(403).send(envelopeFor(request,"forbidden"));
    sessions.set(request,auth.token);
    if(!priceSync)return reply.code(503).send(envelopeFor(request,"console_unavailable"));
  });

  app.post<{Body:{version:1;items:PriceItem[]}}>("/preview",{bodyLimit:16_384,schema:{
    querystring:objectSchema({}),body:objectSchema({version:{const:1},
      items:{type:"array",minItems:1,maxItems:100,items:objectSchema(fields)}}),
    response:{200:objectSchema({...envelope,preview_token:previewTokenSchema,changes:changesSchema,
      expires_at:{type:"string",format:"date-time"}}),...errors},
  }},async(request,reply)=>{
    let changes:PriceChange[];
    try {changes=await priceSync!.preview(request.body.items);}
    catch(error){
      if(error instanceof InvalidPriceItems)return reply.code(400).send(envelopeFor(request,"invalid_request"));
      throw error;
    }
    const expiresAt=Date.now()+previewLifetimeMs;
    return reply.send({...envelopeFor(request,"ok"),changes,expires_at:new Date(expiresAt).toISOString(),
      preview_token:tokens.seal(sessions.get(request)!,{id:randomUUID(),expiresAt,changes})});
  });

  app.post<{Body:{preview_token:string}}>("/apply",{bodyLimit:26_000,schema:{
    querystring:objectSchema({}),body:objectSchema({preview_token:previewTokenSchema}),
    response:{200:objectSchema({...envelope,changed:{type:"integer",minimum:0,maximum:100},replayed:{type:"boolean"}}),...errors},
  }},async(request,reply)=>{
    const preview=tokens.open(sessions.get(request)!,request.body.preview_token);
    if(!preview)return reply.code(409).send(envelopeFor(request,"preview_conflict"));
    try {
      const {replayed}=await priceSync!.apply(preview.id,preview.changes);
      return reply.send({...envelopeFor(request,"ok"),replayed,
        changed:preview.changes.filter(change=>change.previous_price!==change.price).length});
    } catch(error){
      if(error instanceof PriceSyncConflict || error instanceof InvalidPriceItems)
        return reply.code(409).send(envelopeFor(request,"preview_conflict"));
      throw error;
    }
  });
};
