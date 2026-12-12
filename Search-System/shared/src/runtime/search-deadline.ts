import type {SearchTraceCapture} from "./search-trace.js";

// Leave room to send the v1 error before the app's 15s idle socket timeout.
export const DEFAULT_SEARCH_DEADLINE_MS=14_000;

export class SearchCancelledError extends Error {
  constructor(readonly code:"SEARCH_DEADLINE_EXCEEDED"|"SEARCH_CLIENT_DISCONNECTED") {
    super("Search execution cancelled");
  }
}

export interface SearchExecution {
  readonly signal:AbortSignal;
  readonly trace?:SearchTraceCapture;
  remainingMs():number;
}

export function createSearchDeadline(milliseconds:number,trace?:SearchTraceCapture) {
  const expires=performance.now()+milliseconds;
  const controller=new AbortController();
  const expire=()=>controller.abort(new SearchCancelledError("SEARCH_DEADLINE_EXCEEDED"));
  const timer=setTimeout(expire,milliseconds);
  timer.unref();
  const execution:SearchExecution={
    signal:controller.signal,
    trace,
    remainingMs(){
      const remaining=Math.ceil(expires-performance.now());
      if(remaining<=0)expire();
      controller.signal.throwIfAborted();
      return remaining;
    },
  };
  return {
    execution,
    disconnect(){controller.abort(new SearchCancelledError("SEARCH_CLIENT_DISCONNECTED"));},
    close(){clearTimeout(timer);},
  };
}
