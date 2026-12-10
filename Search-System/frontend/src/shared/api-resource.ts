export type ApiResource<T>=
  | {status:"unavailable";reason:"not_connected"|"request_failed"}
  | {status:"loading"}
  | {status:"ready";data:T};

export type ResourceLoader<T>=(signal:AbortSignal)=>Promise<T>;

/** No request is issued until a reviewed endpoint adapter is explicitly supplied. */
export function observeResource<T>(
  loader:ResourceLoader<T>|undefined,
  update:(value:ApiResource<T>)=>void,
):()=>void {
  if(!loader){
    update({status:"unavailable",reason:"not_connected"});
    return ()=>{};
  }
  const controller=new AbortController();
  update({status:"loading"});
  void Promise.resolve().then(()=>{
    controller.signal.throwIfAborted();
    return loader(controller.signal);
  }).then(
    data=>{if(!controller.signal.aborted)update({status:"ready",data});},
    ()=>{if(!controller.signal.aborted)update({status:"unavailable",reason:"request_failed"});},
  );
  return ()=>controller.abort();
}
