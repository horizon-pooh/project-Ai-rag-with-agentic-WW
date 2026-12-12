import {databaseErrorCode} from "../database/postgres.js";

type Reason="identity_invalid"|"schema_unavailable"|"check_failed"|"heartbeat_missing";
export type DependencyState=
  | {status:"disabled"|"checking";checked_at:null}
  | {status:"ready";checked_at:string}
  | {status:"unavailable";checked_at:string;reason:Reason};
export type DependencyProbe<T=unknown>=(signal:AbortSignal)=>Promise<T>;

/** On-demand sampling: no background timers or parallel probes for the same dependency. */
export function createDependencyProbe<T>(probe:DependencyProbe<T>|undefined,signal:AbortSignal,intervalMs=5_000,now=()=>performance.now(),
  describe?:(value:T)=>DependencyState) {
  let result:DependencyState={status:probe?"checking":"disabled",checked_at:null};
  let running=false,refreshAt=0,staleAt=0;
  const complete=(next:DependencyState)=>{
    result=next;
    refreshAt=now()+intervalMs;
    staleAt=refreshAt+10_000;
  };
  return ():DependencyState => {
    if(probe && !running && !signal.aborted && now()>=refreshAt){
      running=true;
      void Promise.resolve().then(()=>{
        signal.throwIfAborted();
        return probe(signal);
      }).then(
        value=>complete(describe?describe(value):{status:"ready",checked_at:new Date().toISOString()}),
        error=>{
          const code=databaseErrorCode(error);
          const reason=code==="CATALOG_DB_IDENTITY_INVALID" || code==="CONSOLE_DB_IDENTITY_INVALID"?"identity_invalid":
            code==="CONSOLE_SCHEMA_UNAVAILABLE" || code==="CATALOG_SCHEMA_UNAVAILABLE"?"schema_unavailable":"check_failed";
          complete({status:"unavailable",reason,checked_at:new Date().toISOString()});
        },
      ).finally(()=>{running=false;});
    }
    return running && now()>=staleAt?{status:"checking",checked_at:null}:result;
  };
}
