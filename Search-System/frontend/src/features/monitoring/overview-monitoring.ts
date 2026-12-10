import {ConsoleAuthError} from "../auth/console-auth-api.ts";
import {consoleEventsUrl} from "./console-monitoring-client.ts";

export type Snapshot<T>=
  | {kind:"loading"|"unknown"}
  | {kind:"current"|"lastKnown";data:T;receivedAt:string};

export function watchSnapshot<T>(
  read:(signal:AbortSignal)=>Promise<T>,intervalMs:number|undefined,
  update:(value:Snapshot<T>)=>void,onUnauthorized:()=>void,
) {
  const controller=new AbortController(),{signal}=controller;
  let latest:Extract<Snapshot<T>,{data:T}>|undefined;
  let running=false,pending=false;
  async function refresh() {
    if(signal.aborted)return;
    if(running){pending=true;return;}
    running=true;
    try {
      const result=await read(signal);
      if(signal.aborted)return;
      latest={kind:"current",data:result,receivedAt:new Date().toISOString()};
      update(latest);
    } catch(error) {
      if(signal.aborted)return;
      if(error instanceof ConsoleAuthError && error.kind==="unauthorized") {
        latest=undefined;
        update({kind:"unknown"});
        onUnauthorized();
        return;
      }
      update(latest?{...latest,kind:"lastKnown"}:{kind:"unknown"});
    } finally {
      running=false;
      if(pending){pending=false;void refresh();}
    }
  }

  const poll=intervalMs===undefined?undefined:setInterval(()=>void refresh(),intervalMs);
  void refresh();
  return {refresh,close(){controller.abort();clearInterval(poll);}};
}

export type FeedState="connecting"|"live"|"reconnecting";
type EventConnection=Pick<EventSource,"readyState"|"addEventListener"|"close">;
const CLOSED=2;
const cursorPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:[0-9]{1,16}$/;

/** SSE prompts a fresh snapshot; replayed events are never counted or inserted by the browser. */
export function watchConsoleFeed(
  update:(state:FeedState)=>void,refreshSnapshot:()=>void,
  connect:(url:string)=>EventConnection=url=>new EventSource(url),
) {
  let source:EventConnection|undefined,listeners:AbortController|undefined;
  let retry:ReturnType<typeof setTimeout>|undefined,refresh:ReturnType<typeof setTimeout>|undefined;
  let cursor:string|undefined;
  const queueRefresh=()=>{
    refresh??=setTimeout(()=>{refresh=undefined;refreshSnapshot();},2_000);
  };
  function open() {
    listeners=new AbortController();
    const options={signal:listeners.signal};
    const connection=connect(cursor?`${consoleEventsUrl}?${new URLSearchParams({after:cursor})}`:consoleEventsUrl);
    source=connection;
    connection.addEventListener("open",()=>{update("live");queueRefresh();},options);
    connection.addEventListener("error",()=>{
      update("reconnecting");
      // For retryable network failures EventSource reconnects itself with Last-Event-ID.
      if(connection.readyState===CLOSED) {
        listeners?.abort();
        retry=setTimeout(open,5_000);
      }
    },options);
    for(const type of ["ready","request","gap"])connection.addEventListener(type,event=>{
      if(event instanceof MessageEvent && cursorPattern.test(event.lastEventId))cursor=event.lastEventId;
      if(type!=="ready")queueRefresh();
    },options);
  }

  open();
  return ()=>{
    listeners?.abort();
    source?.close();
    clearTimeout(retry);
    clearTimeout(refresh);
  };
}
