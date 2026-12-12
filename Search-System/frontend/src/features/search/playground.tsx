import {useEffect,useRef,useState,type FormEvent,type ReactNode} from "react";
import {Link} from "react-router-dom";
import {Panel} from "../../shared/components.tsx";
import {ConsoleAuthError} from "../auth/console-auth-api.ts";
import {createConsolePlaygroundApi,draftError,type PlaygroundResult,type SubmittedDraft} from "./console-playground-api.ts";
import {useSnapshot} from "../monitoring/console-monitoring-hooks.tsx";
import {logHref,requestHref} from "../monitoring/console-logs-api.ts";
import type {Translate} from "../../shared/i18n.ts";

const api=createConsolePlaygroundApi();
type Submission={draft:string} & (
  {status:"sending"|"failed"} | {status:"received";result:PlaygroundResult}
);

function JsonDisclosure({label,children}:{label:string;children:ReactNode}){
  return <details className="playground-disclosure">
    <summary>{label}</summary>
    <pre className="log-json">{children}</pre>
  </details>;
}

export function Playground({draft,setDraft,t,csrf,recheck,authBusy,remember,history}:{
  draft:string;setDraft:(text:string)=>void;t:Translate;csrf:string;recheck:()=>void;authBusy:boolean;
  remember:(value:SubmittedDraft)=>void;history:{requestId:string;restored:boolean}|null;
}){
  const {value:reference,refresh}=useSnapshot(api.reference,undefined,recheck);
  const spec="data" in reference?reference.data:null;
  const [exampleId,setExampleId]=useState("");
  const example=spec?.examples.find(item=>item.id===exampleId)??spec?.examples[0];
  const [submission,setSubmission]=useState<Submission>();
  const [error,setError]=useState<ReturnType<typeof draftError>>(null);
  const editor=useRef<HTMLTextAreaElement>(null);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  const updateDraft=(value:string)=>{setDraft(value);setError(null);};

  async function send(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(active.current || authBusy)return;
    const error=draftError(draft);
    setError(error);
    if(error){editor.current?.focus();return;}
    const controller=new AbortController();
    active.current=controller;
    const submitted=draft;
    setSubmission({draft:submitted,status:"sending"});
    try {
      const result=await api.send(submitted,csrf,controller.signal);
      if(!controller.signal.aborted){
        setSubmission({draft:submitted,status:"received",result});
        if(result.httpStatus!==403)remember({requestId:result.requestId,draft:submitted});
      }
    } catch(error) {
      if(controller.signal.aborted)return;
      setSubmission({draft:submitted,status:"failed"});
      if(error instanceof ConsoleAuthError && error.kind==="unauthorized")recheck();
    } finally {
      if(active.current===controller)active.current=null;
    }
  }

  return <div className="playground">
    <div className="page-grid editor-grid">
      <Panel title={t("requestDraft")}>
        {history && <p className="panel-caption log-request-id">
          {t(history.restored?"historyDraftRestored":"historyDraftStarter")} <code>{history.requestId}</code>
        </p>}
        <form onSubmit={send}>
          {example && <div className="playground-example">
            <label htmlFor="playground-example">{t("playgroundExamples")}</label>
            <select id="playground-example" value={example.id} onChange={event=>setExampleId(event.currentTarget.value)}>
              {spec?.examples.map(item=><option key={item.id} value={item.id}>
                {item.id==="keyword"?t("exampleKeyword"):item.id==="hybrid"?t("exampleHybrid"):item.label}
              </option>)}
            </select>
            <button type="button" className="button" onClick={()=>{updateDraft(example.draft);editor.current?.focus();}}>
              {t(draft?"replaceWithExample":"loadExample")}
            </button>
          </div>}
          <label className="sr-only" htmlFor="request-draft">{t("requestDraft")}</label>
          <textarea ref={editor} id="request-draft" className="json-input" spellCheck={false}
            value={draft} onChange={event=>updateDraft(event.currentTarget.value)} aria-invalid={error!==null}
            aria-describedby={error?"draft-hint draft-error":"draft-hint"}/>
          <p className="panel-caption" id="draft-hint">{t("draftHint")}</p>
          {error && <p className="auth-error" id="draft-error" role="alert">{t(error)}</p>}
          <button type="submit" className="button primary" disabled={authBusy || submission?.status==="sending"}>
            {t(submission?.status==="sending"?"sendingPlayground":"sendPlayground")}
          </button>
        </form>
      </Panel>
      <Panel title={t("response")}>
        <div role="status">
          {!submission && <p>{t("responseHint")}</p>}
          {submission?.status==="sending" && <p>{t("sendingPlayground")}</p>}
          {submission?.status==="failed" && <p>{t("playgroundRequestFailed")}</p>}
          {submission?.status==="received" && <p><strong>HTTP {submission.result.httpStatus}</strong> · <code>{submission.result.outcome}</code></p>}
        </div>
        {submission && <>
          {draft!==submission.draft && <p className="panel-caption">{t("draftChanged")}</p>}
          <JsonDisclosure label={t("submittedJson")}>{submission.draft}</JsonDisclosure>
        </>}
        {submission?.status==="received" && <>
          <p className="log-request-id">{t("logRequestId")}: <code>{submission.result.requestId}</code></p>
          <pre className="log-json">{JSON.stringify(submission.result.body,null,2)}</pre>
          {submission.result.httpStatus!==403 && <div className="log-actions">
            <Link className="button" to={logHref(new URLSearchParams(),submission.result.requestId,null)}>{t("openLogs")}</Link>
            <Link className="button" to={requestHref(new URLSearchParams(),submission.result.requestId,null)}>{t("openRequestDetail")}</Link>
          </div>}
        </>}
      </Panel>
    </div>
    <Panel title={t("playgroundReference")}>
      <p className="panel-caption">{t("playgroundContract")}</p>
      {reference.kind==="loading" && <p role="status">{t("loading")}</p>}
      {(reference.kind==="unknown" || reference.kind==="lastKnown") && <p role="status">
        {t(reference.kind==="lastKnown"?"lastKnown":"requestFailed")}
      </p>}
      {spec && <>
        <JsonDisclosure label={t("requestSchema")}>{JSON.stringify(spec.requestSchema,null,2)}</JsonDisclosure>
        <JsonDisclosure label={t("responseSchema")}>{JSON.stringify(spec.responseSchema,null,2)}</JsonDisclosure>
      </>}
      <button type="button" className="button" onClick={refresh}>{t("refreshReference")}</button>
    </Panel>
  </div>;
}
