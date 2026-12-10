import {useCallback,useEffect,useRef,useState} from "react";
import type {Translate} from "../../shared/i18n.ts";
import {watchConsoleFeed,watchSnapshot,type FeedState,type Snapshot} from "./overview-monitoring.ts";

export function useSnapshot<T>(read:(signal:AbortSignal)=>Promise<T>,interval:number|undefined,recheck:()=>void) {
  const [value,setValue]=useState<Snapshot<T>>({kind:"loading"});
  const watcher=useRef<ReturnType<typeof watchSnapshot<T>>|null>(null);
  useEffect(()=>{
    const current=watchSnapshot(read,interval,setValue,recheck);
    watcher.current=current;
    return ()=>{current.close();watcher.current=null;};
  },[read,interval,recheck]);
  const refresh=useCallback(()=>{void watcher.current?.refresh();},[]);
  return {value,refresh};
}

export function LiveFeed({refresh,t}:{refresh:()=>void;t:Translate}){
  const [state,setState]=useState<FeedState>("connecting");
  useEffect(()=>watchConsoleFeed(setState,refresh),[refresh]);
  return <span className={`badge badge-${state==="live"?"ready":state==="connecting"?"loading":"unavailable"}`}>
    {t(state)}
  </span>;
}
