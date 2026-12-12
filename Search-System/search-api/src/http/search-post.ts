import type {FastifyError,FastifyReply,FastifyRequest} from "fastify";
import type {ToolApiService} from "../../../shared/src/services/tool-api.service.js";
import {CatalogDataError,CatalogInputError} from "../../../shared/src/types/catalog-read.types.js";
import type {ContractIssue} from "../../../shared/src/types/tool-search.types.js";
import {searchRequestSchema} from "../../../shared/src/schemas/search-request.schema.js";
import {searchResponseSchema} from "../../../shared/src/schemas/search-response.schema.js";
import {httpErrorSchema} from "../../../shared/src/schemas/tool-http.schema.js";
import {validateToolSearchResponse} from "../../../shared/src/validation/tool-search.validation.js";
import {databaseErrorCode} from "../../../shared/src/database/postgres.js";
import {executeSearchRequest} from "./search-execution.js";
import {traceStage,type SearchTraceCapture} from "../../../shared/src/runtime/search-trace.js";

export const searchPostSchema={
  body:searchRequestSchema,querystring:{type:"object",additionalProperties:false,properties:{}},
  response:{200:searchResponseSchema,400:searchResponseSchema,401:httpErrorSchema,409:searchResponseSchema,
    413:httpErrorSchema,415:httpErrorSchema,503:searchResponseSchema},
};

function validationIssues(error:Partial<FastifyError>):ContractIssue[] {
  return (error.validation??[]).map(v=>{
    const property=v.params?.additionalProperty??v.params?.missingProperty;
    const suffix=typeof property==="string"?"/"+property.replace(/~/g,"~0").replace(/\//g,"~1"):"";
    const prefix=error.validationContext==="body"?"":"/"+(error.validationContext??"request");
    return {path:(prefix+(v.instancePath??"")+suffix)||"/",code:v.keyword??"invalid_value",message:"Invalid request value"};
  });
}

export function searchHttpError(input:unknown,request:FastifyRequest,reply:FastifyReply) {
  const error:Partial<FastifyError>=typeof input==="object" && input!==null?input:{};
  let statusCode=503,issues:ContractIssue[]=[{path:"/",code:"search_unavailable",message:"Search is temporarily unavailable"}];
  let status="search_unavailable";
  if(error instanceof CatalogInputError){statusCode=400;status="invalid_request";issues=error.issues;}
  else if(error.validation){statusCode=400;status="invalid_request";issues=validationIssues(error);}
  else if(["FST_ERR_CTP_INVALID_JSON_BODY","FST_ERR_CTP_EMPTY_JSON_BODY","FST_ERR_CTP_INVALID_MEDIA_TYPE","FST_ERR_CTP_BODY_TOO_LARGE"].includes(error.code??"")){
    statusCode=error.code==="FST_ERR_CTP_BODY_TOO_LARGE"?413:error.code==="FST_ERR_CTP_INVALID_MEDIA_TYPE"?415:400;
    status="invalid_request";issues=[{path:"/",code:statusCode===413?"body_too_large":statusCode===415?"unsupported_media_type":"invalid_json",message:"Supply a valid JSON request within 64 KiB"}];
  } else request.log.error({request_id:request.id,code:databaseErrorCode(error)},"Search request failed");
  return reply.code(statusCode).send({version:"1",request_id:request.id,status,issues});
}

export function searchPostHandler(service:ToolApiService|null,deadlineMs:number,
  capture?:(request:FastifyRequest)=>SearchTraceCapture|undefined) {
  return async(request:FastifyRequest,reply:FastifyReply)=>{
    if(!service)return reply.code(503).send({version:"1",request_id:request.id,status:"search_unavailable",
      issues:[{path:"/",code:"search_disabled",message:"The Search runtime is disabled"}]});
    const response=await executeSearchRequest(reply,deadlineMs,async execution=>{
      const result=await service.search(request.body,request.id,execution);
      await traceStage(execution.trace,"response_validation",async()=>{
        if(!validateToolSearchResponse(result).valid)throw new CatalogDataError();
      });
      return result;
    },capture?.(request));
    if(response===undefined)return;
    const status=response.status==="invalid_request"?400:response.status==="constraint_conflict"?409:response.status==="search_unavailable"?503:200;
    return reply.code(status).send(response);
  };
}
