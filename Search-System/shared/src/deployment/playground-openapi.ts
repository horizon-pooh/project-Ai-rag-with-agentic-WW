import {toolOpenApiDocument} from "./tool-openapi.js";
import {objectSchema} from "../schemas/contract-schema.helpers.js";
import {consoleEnvelope} from "../../../console-api/src/schemas/console-telemetry.schema.js";

export const PLAYGROUND_SEARCH_PATH="/playground/search";
export const PLAYGROUND_REFERENCE_PATH="/playground/reference";
export const playgroundAccessError=objectSchema({...consoleEnvelope,status:{enum:["unauthorized","forbidden"]}});

export function playgroundOpenApiDocument(cookieName:string) {
  const publicApi=toolOpenApiDocument();
  const search=publicApi.paths["/api/search"].post;
  const accessError=(description:string)=>({description,content:{"application/json":{
    schema:{$ref:"#/components/schemas/PlaygroundAccessError"},
  }}});
  return {
    openapi:publicApi.openapi,
    info:{title:"Console Search Playground",version:"1.0.0",description:"Run a Search v1 JSON request using the current Search runtime."},
    servers:[{url:"/admin/api/v1"}],
    paths:{[PLAYGROUND_SEARCH_PATH]:{post:{
      ...search,summary:"Run Search v1 with a Console session",
      security:[{consoleSession:[],csrfToken:[]}],
      requestBody:{required:true,content:{"application/json":{
        ...search.requestBody.content["application/json"],
        examples:{
          keyword:{summary:"Keyword query",value:{version:"1",query:"ทีวี",limit:5}},
          hybrid:{summary:"Keyword and semantic query",value:{version:"1",query:"ทีวี",semantic_query:"ทีวีสำหรับดูหนังในห้องนั่งเล่น",limit:5}},
        },
      }}},
      responses:{...search.responses,
        "401":accessError("Console session missing, expired or revoked"),
        "403":accessError("Origin or CSRF token did not match"),
        "503":{...search.responses["503"],description:"Search runtime disabled, Console auth storage unavailable, or Search failed"},
      },
    }}},
    components:{
      securitySchemes:{
        consoleSession:{type:"apiKey",in:"cookie",name:cookieName},
        csrfToken:{type:"apiKey",in:"header",name:"X-CSRF-Token"},
      },
      schemas:{
        SearchRequest:publicApi.components.schemas.SearchRequest,SearchResponse:publicApi.components.schemas.SearchResponse,
        HttpError:publicApi.components.schemas.HttpError,PlaygroundAccessError:playgroundAccessError,
      },
    },
  };
}
