import {useCallback,useEffect,useRef,useState} from "react";
import {ConsoleAuthError,createConsoleAuthApi,type ConsoleCredentials,type ConsoleSession} from "./console-auth-api.ts";

const api=createConsoleAuthApi();
type SessionState=
  | {status:"checking"}
  | {status:"unavailable"}
  | {status:"signed_out";expired:boolean;explicitLogout?:boolean}
  | {status:"authenticated";session:ConsoleSession};

/** Auth changes cancel stale checks; failed mutations are never automatically replayed. */
export function useConsoleSession(){
  const [state,setState]=useState<SessionState>({status:"checking"});
  const [busy,setBusy]=useState(false);
  const active=useRef<AbortController|null>(null);
  const writing=useRef(false);
  const lastAdmin=useRef(false);

  const check=useCallback(async()=>{
    if(active.current)return;
    const controller=new AbortController();
    active.current=controller;
    try{
      const session=await api.session(controller.signal);
      if(!controller.signal.aborted){
        lastAdmin.current=true;
        setState(Date.parse(session.expires_at)>Date.now()?{status:"authenticated",session}:{status:"signed_out",expired:true});
      }
    }catch(error){
      if(!controller.signal.aborted)setState(error instanceof ConsoleAuthError && error.kind==="unauthorized"?
        {status:"signed_out",expired:lastAdmin.current}:
        {status:"unavailable"});
    }finally{if(active.current===controller)active.current=null;}
  },[]);

  useEffect(()=>{
    void check();
    return ()=>{
      active.current?.abort();
      active.current=null;
    };
  },[check]);

  const session=state.status==="authenticated"?state.session:null;
  useEffect(()=>{
    if(!session)return;
    const expires=Date.parse(session.expires_at);
    const expire=()=>{
      if(Date.now()<expires || writing.current)return;
      active.current?.abort();
      active.current=null;
      setState({status:"signed_out",expired:true});
    };
    const onFocus=()=>{
      if(document.visibilityState!=="visible")return;
      if(Date.now()>=expires)expire();
      else void check();
    };
    const deadline=setTimeout(expire,Math.min(2_147_483_647,Math.max(0,expires-Date.now())));
    const refresh=setInterval(onFocus,60_000);
    window.addEventListener("focus",onFocus);
    document.addEventListener("visibilitychange",onFocus);
    return ()=>{
      clearTimeout(deadline);
      clearInterval(refresh);
      window.removeEventListener("focus",onFocus);
      document.removeEventListener("visibilitychange",onFocus);
    };
  },[session,check]);

  async function mutate(action:(signal:AbortSignal)=>Promise<SessionState>){
    if(writing.current)return false;
    writing.current=true;
    active.current?.abort();
    const controller=new AbortController();
    active.current=controller;
    setBusy(true);
    try {
      const next=await action(controller.signal);
      if(controller.signal.aborted)return false;
      lastAdmin.current=next.status==="authenticated" || (next.status==="signed_out" && next.expired);
      setState(next);
      return true;
    } finally {
      if(active.current===controller)active.current=null;
      writing.current=false;
      if(!controller.signal.aborted)setBusy(false);
    }
  }

  const login=(credentials:ConsoleCredentials)=>mutate(async signal=>{
    const session=await api.login(credentials,signal);
    if(Date.parse(session.expires_at)<=Date.now())throw new ConsoleAuthError("unavailable");
    return {status:"authenticated",session};
  });
  const logout=()=>mutate(async signal=>{
    if(!session)return {status:"signed_out",expired:false};
    try{await api.logout(session.csrf_token,signal);}
    catch(error){
      if(!(error instanceof ConsoleAuthError && error.kind==="unauthorized")){
        if(Date.now()>=Date.parse(session.expires_at))return {status:"signed_out",expired:true};
        throw error;
      }
    }
    return {status:"signed_out",expired:false,explicitLogout:true};
  });
  function retry(){
    if(active.current)return;
    setState({status:"checking"});
    void check();
  }
  return {state,busy,retry,recheck:check,login,logout};
}
