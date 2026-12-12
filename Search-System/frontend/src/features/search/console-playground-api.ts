import {ConsoleAuthError,consoleApiPrefix} from "../auth/console-auth-api.ts";
import {record} from "../monitoring/console-monitoring-client.ts";

const path=`${consoleApiPrefix}/playground`;
const maxRequestBytes=64*1024;
const outcomes:Record<number,readonly string[]>={
  200:["ok","no_matches","needs_clarification"],400:["invalid_request"],403:["forbidden"],
  409:["constraint_conflict"],413:["invalid_request"],415:["invalid_request"],503:["search_unavailable"],
};

export function draftError(draft:string) {
  if(new TextEncoder().encode(draft).length>maxRequestBytes)return "draftTooLarge";
  try {
    if(!record(JSON.parse(draft)))return "draftNotObject";
  } catch {
    return "draftInvalidJson";
  }
  return null;
}

export function createConsolePlaygroundApi(fetcher:typeof fetch=fetch) {
  async function json(route:string,signal:AbortSignal,options:RequestInit={},timeout=10_000) {
    const headers=new Headers(options.headers);
    headers.set("accept","application/json");
    const response=await fetcher(`${path}/${route}`,{...options,headers,
      credentials:"same-origin",cache:"no-store",redirect:"error",
      signal:AbortSignal.any([signal,AbortSignal.timeout(timeout)]),
    });
    if(!/^application\/json(?:;|$)/i.test(response.headers.get("content-type")??""))throw new Error("Unexpected Playground response");
    const body:unknown=await response.json();
    if(!record(body))throw new Error("Invalid Playground response");
    if(response.status===401 && body.version==="1" && body.status==="unauthorized")
      throw new ConsoleAuthError("unauthorized");
    return {response,body};
  }

  return {
    async reference(signal:AbortSignal) {
      const {response,body}=await json("reference",signal);
      const {components,paths}=body;
      if(response.status!==200 || typeof body.openapi!=="string" || !body.openapi.startsWith("3.1.") ||
        !record(components) || !record(components.schemas) || !record(paths))throw new Error("Invalid Playground reference");
      const {SearchRequest,SearchResponse}=components.schemas;
      const search=paths["/playground/search"],post=record(search)?search.post:null;
      const request=record(post)?post.requestBody:null;
      const content=record(request)?request.content:null;
      const media=record(content)?content["application/json"]:null;
      if(!record(SearchRequest) || !record(SearchResponse) || !record(media) || !record(media.examples))
        throw new Error("Invalid Playground reference");
      const examples=Object.entries(media.examples).flatMap(([id,example])=>
        record(example) && record(example.value) && typeof example.summary==="string"?
          [{id,label:example.summary,draft:JSON.stringify(example.value,null,2)}]:[]);
      return {examples,requestSchema:SearchRequest,responseSchema:SearchResponse};
    },
    async send(draft:string,csrf:string,signal:AbortSignal) {
      if(draftError(draft))throw new Error("Invalid JSON draft");
      const {response,body}=await json("search",signal,{
        method:"POST",headers:{"content-type":"application/json","x-csrf-token":csrf},body:draft,
      },20_000);
      const id=response.headers.get("x-request-id"),status=body.status;
      if(body.version!=="1" || !id || body.request_id!==id || typeof status!=="string" ||
        !outcomes[response.status]?.includes(status))throw new Error("Uncorrelated Playground response");
      return {requestId:id,httpStatus:response.status,outcome:status,body};
    },
  };
}

export type PlaygroundResult=Awaited<ReturnType<ReturnType<typeof createConsolePlaygroundApi>["send"]>>;

export interface SubmittedDraft {requestId:string;draft:string}

export function draftFromHistory(requestId:string,last:SubmittedDraft|null) {
  const restored=last?.requestId===requestId;
  return {requestId,restored,draft:restored?last.draft:JSON.stringify({version:"1"},null,2)};
}
