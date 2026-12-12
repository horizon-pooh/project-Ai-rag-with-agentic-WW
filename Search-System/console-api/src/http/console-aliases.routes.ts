import type {FastifyPluginAsync,FastifyRequest} from "fastify";
import {categoryId,nullable,objectSchema} from "../../../shared/src/schemas/contract-schema.helpers.js";
import {consoleEnvelope} from "../schemas/console-telemetry.schema.js";
import {AliasConflict,InvalidAliasLabel,type AliasScope,type ConsoleAliasRepository} from "../repositories/console-aliases.repository.js";
import {validCsrf} from "../services/console-credentials.js";

type Auth={token:string;session:{admin:{id:string}}};
const uuid={type:"string",pattern:"^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$"};
const attributeId={type:"string",pattern:"^AT[0-9]{4}$"};
const label={type:"string",minLength:1,maxLength:120,pattern:"^[^\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f]+$"};
const version={type:"integer",minimum:1,maximum:2147483647};
const date={type:"string",format:"date-time"};
const text={type:"string"};
const scope={category_id:categoryId,attribute_id:nullable(attributeId)};
const alias=objectSchema({...scope,id:uuid,label,normalized:text,active:{type:"boolean"},version,updated_at:date,
  origin:{const:"administrator"}});
const envelope={...consoleEnvelope,status:{const:"ok"}};
const errors=Object.fromEntries([400,401,403,404,409,413,415,503].map(code=>[code,objectSchema({
  ...consoleEnvelope,status:{enum:["invalid_request","unauthorized","forbidden","not_found","alias_conflict","console_unavailable"]},
})]));

export const consoleAliasesPlugin:FastifyPluginAsync<{
  aliases?:ConsoleAliasRepository;origin:string;authorize:(request:FastifyRequest)=>Promise<Auth|null>;
}>=async(app,{aliases,origin,authorize})=>{
  const actors=new WeakMap<FastifyRequest,{id:string;requestId:string}>();
  const replyBody=(request:FastifyRequest,status:string)=>({version:"1",request_id:request.id,status});
  app.addHook("onRequest",async(request,reply)=>{
    if(request.method==="POST" && request.headers.origin!==origin)return reply.code(403).send(replyBody(request,"forbidden"));
    const auth=await authorize(request);
    if(!auth)return reply.code(401).send(replyBody(request,"unauthorized"));
    if(request.method==="POST" && !validCsrf(request.headers["x-csrf-token"],auth.token))
      return reply.code(403).send(replyBody(request,"forbidden"));
    actors.set(request,{id:auth.session.admin.id,requestId:request.id});
    if(!aliases)return reply.code(503).send(replyBody(request,"console_unavailable"));
  });

  app.get<{Querystring:{category_id:string;attribute_id?:string;after?:string}}>("/",{schema:{
    querystring:objectSchema({category_id:categoryId,attribute_id:attributeId,after:uuid},["category_id"]),
    response:{200:objectSchema({...envelope,target:objectSchema({...scope,name:text}),
      items:{type:"array",items:alias},legacy:{type:"array",items:objectSchema({label:text,origin:{const:"legacy"}})},
      legacy_truncated:{type:"boolean"},next_after:nullable(uuid)}),...errors},
  }},async(request,reply)=>{
    const {category_id,attribute_id,after}=request.query;
    const result=await aliases!.list({category_id,attribute_id:attribute_id??null},after??null);
    return result?reply.send({...replyBody(request,"ok"),...result}):reply.code(404).send(replyBody(request,"not_found"));
  });

  const singleAlias=objectSchema({...envelope,alias});
  app.post<{Body:AliasScope & {label:string}}>("/",{bodyLimit:2048,schema:{
    querystring:objectSchema({}),body:objectSchema({...scope,label}),response:{201:singleAlias,...errors},
  }},async(request,reply)=>{
    const {label,...target}=request.body;
    const result=await aliases!.create(target,label,actors.get(request)!);
    return result?reply.code(201).send({...replyBody(request,"ok"),alias:{...result,origin:"administrator"}}):
      reply.code(404).send(replyBody(request,"not_found"));
  });

  for(const action of ["edit","deactivate"] as const)
    app.post<{Params:{id:string};Body:{version:number;label?:string}}>(`/:id/${action}`,{bodyLimit:2048,schema:{
      params:objectSchema({id:uuid}),querystring:objectSchema({}),
      body:objectSchema(action==="edit"?{version,label}:{version}),response:{200:singleAlias,...errors},
    }},async(request,reply)=>{
      const result=await aliases!.edit(request.params.id,request.body.version,request.body.label??null,actors.get(request)!);
      return result?reply.send({...replyBody(request,"ok"),alias:{...result,origin:"administrator"}}):
        reply.code(404).send(replyBody(request,"not_found"));
    });

  app.get<{Params:{id:string};Querystring:{before?:string}}>("/:id/events",{schema:{
    params:objectSchema({id:uuid}),
    querystring:objectSchema({before:{type:"string",pattern:"^[1-9][0-9]{0,9}$"}},[]),
    response:{200:objectSchema({...envelope,next_before:nullable(version),events:{type:"array",items:objectSchema({
      operation:{enum:["create","edit","deactivate"]},version,previous_label:nullable(text),label:text,actor_id:uuid,request_id:uuid,created_at:date,
    })}}),...errors},
  }},async(request,reply)=>{
    const before=request.query.before===undefined?null:Number(request.query.before);
    if(before!==null && before>version.maximum)return reply.code(400).send(replyBody(request,"invalid_request"));
    const result=await aliases!.audit(request.params.id,before);
    return result?reply.send({...replyBody(request,"ok"),...result}):reply.code(404).send(replyBody(request,"not_found"));
  });

  app.setErrorHandler((error,request,reply)=>{
    if(error instanceof AliasConflict)return reply.code(409).send(replyBody(request,"alias_conflict"));
    if(error instanceof InvalidAliasLabel)return reply.code(400).send(replyBody(request,"invalid_request"));
    throw error;
  });
};
