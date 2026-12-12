import type {SearchTrace} from "./search-trace.js";

export type SearchRoute="search"|"details";
export type SearchSource="public"|"playground";
export const searchOutcomes=[
  "ok","no_matches","needs_clarification","not_found","invalid_request","constraint_conflict","search_unavailable","client_disconnected","other",
] as const;
export type SearchOutcome=typeof searchOutcomes[number];

export interface RequestSummary {
  capture:"redacted";
  has_query:boolean;
  has_semantic_query:boolean;
  has_exact:boolean;
  category_id_count:number;
  brand_count:number;
  feature_count:number;
  spec_count:number;
  has_price:boolean;
}

export interface ResponseSummary {
  capture:"redacted";
  semantic_available?:boolean;
  returned_count?:number;
  issue_count?:number;
}

export interface SearchTelemetryEvent {
  trace?:SearchTrace;
  source?:SearchSource;
  request_id:string;
  route:SearchRoute;
  finished_at:string;
  http_status:number;
  duration_ms:number;
  outcome:SearchOutcome;
  request_summary:RequestSummary|null;
  response_summary:ResponseSummary|null;
}
export type SearchTelemetryWriter=(batch:readonly SearchTelemetryEvent[])=>Promise<void>;

const MAX_PENDING=64,BATCH=16,COOLDOWN_MS=5_000,MAINTENANCE_MS=60_000;

/** Best effort: at most one writer; retry new work, never replay a failed batch. */
export function createSearchTelemetry(write:SearchTelemetryWriter,onFailure:(error:unknown)=>void=()=>{},now=()=>performance.now()) {
  const queued:SearchTelemetryEvent[]=[];
  let scheduled:NodeJS.Immediate|undefined,active:Promise<void>|undefined,closed=false,blockedUntil=0,dropped=0;
  function schedule(maintenance=false){
    if(closed || active || scheduled || now()<blockedUntil || (!maintenance && !queued.length))return;
    scheduled=setImmediate(()=>{
      scheduled=undefined;
      const batch=queued.splice(0,BATCH);
      active=Promise.resolve().then(()=>write(batch)).catch(error=>{
        blockedUntil=now()+COOLDOWN_MS;
        dropped+=batch.length+queued.length;
        queued.length=0;
        onFailure(error);
      }).finally(()=>{
        active=undefined;
        schedule();
      });
    });
  }
  const timer=setInterval(()=>schedule(true),MAINTENANCE_MS);
  timer.unref();
  schedule(true);
  return {
    record(event:SearchTelemetryEvent){
      if(closed || now()<blockedUntil || queued.length>=MAX_PENDING){dropped++;return;}
      queued.push(event);
      schedule();
    },
    stats(){return {pending:queued.length,writing:active!==undefined,dropped};},
    async close(){
      closed=true;
      clearInterval(timer);
      clearImmediate(scheduled);
      dropped+=queued.length;
      queued.length=0;
      await active;
    },
  };
}
export type SearchTelemetry=ReturnType<typeof createSearchTelemetry>;
