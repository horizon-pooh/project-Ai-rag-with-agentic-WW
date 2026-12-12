import type {FastifyPluginAsync,FastifyRequest} from "fastify";
import {configurationFields,configurationKeys,type ConfigurationApplyMode,type ConfigurationValues} from "../config/console-configuration.js";
import {ConfigurationConflict,type ConsoleConfigurationRepository} from "../repositories/console-configuration.repository.js";
import type {manageSearchConfiguration} from "../runtime/console-configuration-runtime.js";
import {nullable,objectSchema} from "../../../shared/src/schemas/contract-schema.helpers.js";
import {consoleEnvelope} from "../schemas/console-telemetry.schema.js";
import {validCsrf} from "../services/console-credentials.js";

type Auth={token:string;session:{admin:{id:string}}};
type Runtime=ReturnType<typeof manageSearchConfiguration>["effective"];
export type ConsoleConfigurationOptions={repository:ConsoleConfigurationRepository;runtime:Runtime;instance:string;canActivate:boolean};
const uuid={type:"string",pattern:"^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$"};
const sequence={type:"string",pattern:"^[1-9][0-9]{0,18}$"};
const bool={type:"boolean"};
const positive={type:"integer",minimum:1,maximum:2147483647};
const boundedDraftValue={type:"integer",minimum:-1_000_000,maximum:1_000_000};
const settings=objectSchema(Object.fromEntries(configurationKeys.map(field=>[field,boundedDraftValue])));
const fieldName={enum:configurationKeys};
const applyMode={enum:["controlled_restart","runtime_rebuild"]};
const savedVersion=objectSchema({
  id:uuid,number:sequence,kind:{enum:["baseline","validated"]},settings,base_version:nullable(uuid),restored_from:nullable(uuid),
  created_at:{type:"string",format:"date-time"},request_id:uuid,
});
const validation=objectSchema({
  ok:bool,version_id:nullable(uuid),issues:{type:"array",items:objectSchema({
    field:nullable(fieldName),code:{enum:["out_of_range","no_changes","effective_drift"]},
  })},
});
const draft=objectSchema({id:uuid,revision:positive,settings,restored_from:nullable(uuid),validation:nullable(validation)});
const ok={...consoleEnvelope,status:{const:"ok"}};
const instant={type:"string",format:"date-time"};
const activation=objectSchema({id:uuid,version_id:uuid,mode:applyMode,request_id:uuid,requested_at:instant,
  api_ack_at:nullable(instant),worker_ack_at:nullable(instant),completed_at:nullable(instant)});
const workspace={...ok,active:nullable(savedVersion),draft:nullable(draft),activation:nullable(activation),matches_effective:bool,diff:{
  type:"array",items:objectSchema({field:fieldName,before:boundedDraftValue,after:boundedDraftValue,apply_mode:applyMode}),
}};
const credential={enum:["configured","not_configured"]};
const runtimeSchema=objectSchema({
  version_id:nullable(uuid),
  values:settings,search_enabled:bool,product_hybrid_enabled:bool,category_semantic_enabled:bool,managed_catalog:bool,
  query_cache_enabled:nullable(bool),embedding_profile:nullable(objectSchema({
    model_id:{type:"string",pattern:"^EM[0-9]{4}$"},dimensions:positive,
  })),
  credential_status:objectSchema({search_token:credential,catalog_password:credential,embedding_api_key:credential,console_password:credential}),
  worker_management:{const:"deployment_managed"},history_policy:{const:"server_managed"},
});
const fields=configurationKeys.map(field=>({field,...configurationFields[field]}));
const fieldSchema=objectSchema({field:fieldName,min:positive,max:positive,
  group:{enum:["database","cache"]},apply_mode:applyMode,consumer:{enum:fields.map(field=>field.consumer)}});
const errors=Object.fromEntries([400,401,403,404,409,413,415,503].map(code=>[code,objectSchema({
  ...consoleEnvelope,status:{enum:["invalid_request","unauthorized","forbidden","not_found","configuration_conflict","console_unavailable"]},
})]));
const empty=objectSchema({});

export const consoleConfigurationPlugin:FastifyPluginAsync<{
  configuration?:ConsoleConfigurationOptions;
  origin:string;authorize:(request:FastifyRequest)=>Promise<Auth|null>;
}>=async(app,{configuration,origin,authorize})=>{
  const actors=new WeakMap<FastifyRequest,{id:string;requestId:string}>();
  const replyBody=(request:FastifyRequest,status:string)=>({version:"1",request_id:request.id,status});
  const repository=configuration?.repository;
  app.addHook("onRequest",async(request,reply)=>{
    if(request.method==="POST" && request.headers.origin!==origin)return reply.code(403).send(replyBody(request,"forbidden"));
    const auth=await authorize(request);
    if(!auth)return reply.code(401).send(replyBody(request,"unauthorized"));
    if(request.method==="POST" && !validCsrf(request.headers["x-csrf-token"],auth.token))
      return reply.code(403).send(replyBody(request,"forbidden"));
    actors.set(request,{id:auth.session.admin.id,requestId:request.id});
    if(!configuration)return reply.code(503).send(replyBody(request,"console_unavailable"));
  });
  app.setErrorHandler((error,request,reply)=>{
    if(error instanceof ConfigurationConflict)return reply.code(409).send(replyBody(request,"configuration_conflict"));
    throw error;
  });

  app.get("/",{schema:{querystring:empty,response:{200:objectSchema({...workspace,fields:{type:"array",items:fieldSchema},
    effective:runtimeSchema,activation_supported:bool}),...errors}}},async(request,reply)=>{
    const state=await repository!.read(),runtime=configuration!.runtime();
    return reply.send({...replyBody(request,"ok"),...state,fields,activation_supported:configuration!.canActivate,effective:{...runtime,
      worker_management:"deployment_managed",history_policy:"server_managed",
      credential_status:{...runtime.credential_status,console_password:"configured"},
    }});
  });

  app.get<{Querystring:{before?:string}}>("/versions",{schema:{
    querystring:objectSchema({before:sequence},[]),
    response:{200:objectSchema({...ok,items:{type:"array",items:savedVersion},next_before:nullable(sequence)}),...errors},
  }},async(request,reply)=>{
    const before=request.query.before??null;
    if(before && BigInt(before)>9_223_372_036_854_775_807n)return reply.code(400).send(replyBody(request,"invalid_request"));
    return reply.send({...replyBody(request,"ok"),...await repository!.versions(before)});
  });

  const changeOptions={bodyLimit:4096,schema:{querystring:empty,body:empty,response:{200:objectSchema(workspace),...errors}}};
  app.post("/drafts",changeOptions,async(request,reply)=>
    reply.send({...replyBody(request,"ok"),...await repository!.create(actors.get(request)!)}));
  app.post<{Params:{id:string}}>("/versions/:id/restore",{...changeOptions,schema:{...changeOptions.schema,params:objectSchema({id:uuid})}},
    async(request,reply)=>{
      const restored=await repository!.restore(request.params.id,actors.get(request)!);
      return restored?reply.send({...replyBody(request,"ok"),...restored}):reply.code(404).send(replyBody(request,"not_found"));
    });

  app.post<{Params:{id:string};Body:{revision:number;version_id:string;mode:ConfigurationApplyMode}}>(
    "/drafts/:id/activate",{...changeOptions,schema:{...changeOptions.schema,params:objectSchema({id:uuid}),
      body:objectSchema({revision:positive,version_id:uuid,mode:applyMode,confirm:{const:true}})}},async(request,reply)=>{
      if(!configuration!.canActivate)return reply.code(503).send(replyBody(request,"console_unavailable"));
      const {revision,version_id,mode}=request.body;
      const state=await repository!.activate(request.params.id,revision,version_id,mode,configuration!.instance,actors.get(request)!);
      return reply.send({...replyBody(request,"ok"),...state});
    });

  for(const action of ["edit","validate","discard"] as const){
    app.post<{Params:{id:string};Body:{revision:number;settings?:ConfigurationValues}}>(`/drafts/:id/${action}`,{
      ...changeOptions,schema:{...changeOptions.schema,params:objectSchema({id:uuid}),
        body:objectSchema(action==="edit"?{revision:positive,settings}:{revision:positive})},
    },async(request,reply)=>{
      const {id}=request.params,{revision,settings}=request.body;
      const result=action==="edit"?await repository!.edit(id,revision,settings!):
        action==="validate"?await repository!.validate(id,revision,actors.get(request)!):await repository!.discard(id,revision);
      return reply.send({...replyBody(request,"ok"),...result});
    });
  }
};
