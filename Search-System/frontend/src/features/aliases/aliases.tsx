import {useCallback,useEffect,useRef,useState,type FormEvent} from "react";
import {Link,useNavigate,useSearchParams} from "react-router-dom";
import {Panel} from "../../shared/components.tsx";
import {aliasScope,aliasesHref,aliasesLocation,attributeIdPattern,type AliasScope} from "./aliases-location.ts";
import {catalogHref,categoryId} from "../catalog/catalog-location.ts";
import {AliasActionError,createConsoleAliasesApi,validAliasLabel,type ConsoleAlias} from "./console-aliases-api.ts";
import {ConsoleAuthError} from "../auth/console-auth-api.ts";
import {useSnapshot} from "../monitoring/console-monitoring-hooks.tsx";
import type {Locale,MessageKey,Translate} from "../../shared/i18n.ts";

const api=createConsoleAliasesApi();
type Props={t:Translate;locale:Locale;csrf:string;authBusy:boolean;recheck:()=>void};
type Draft={mode:"create";label:string}|{mode:"edit";original:ConsoleAlias;label:string}|{mode:"deactivate";original:ConsoleAlias};
type Receipt=Awaited<ReturnType<typeof api.create>>;
const errors={conflict:"aliasConflict",forbidden:"authForbidden",rejected:"aliasInvalidLabel",missing:"aliasNotFound",
  unavailable:"aliasUnavailable"} as const;

function TargetSelector({scope,t}:{scope:AliasScope|null;t:Translate}){
  const navigate=useNavigate();
  const [attribute,setAttribute]=useState(!!scope?.attribute_id);
  function open(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    const target=aliasScope(String(form.get("category_id")??""),attribute?String(form.get("attribute_id")??""):null);
    if(target)navigate(aliasesHref(target));
  }
  return <Panel title={t("aliasChooseTarget")}>
    <form className="log-filters" onSubmit={open}>
      <label>{t("aliasTargetType")}<select value={attribute?"attribute":"category"} onChange={event=>setAttribute(event.target.value==="attribute")}>
        <option value="category">{t("aliasCategory")}</option><option value="attribute">{t("aliasAttribute")}</option>
      </select></label>
      <label>{t("traceCategoryId")}<input name="category_id" maxLength={6} pattern={categoryId.source} placeholder="TV0108"
        defaultValue={scope?.category_id??""} required/></label>
      {attribute && <label>{t("traceAttributeId")}<input name="attribute_id" maxLength={6} pattern={attributeIdPattern.source}
        defaultValue={scope?.attribute_id??""} placeholder="AT0048" required/></label>}
      <div className="log-actions"><button className="button" type="submit">{t("aliasOpenTarget")}</button></div>
    </form>
  </Panel>;
}

function AliasAudit({item,t,locale,recheck,close}:Pick<Props,"t"|"locale"|"recheck"> & {item:ConsoleAlias;close:()=>void}){
  const [before,setBefore]=useState<number|null>(null);
  const load=useCallback((signal:AbortSignal)=>api.audit(signal,item.id,before),[item.id,before]);
  const {value,refresh}=useSnapshot(load,undefined,recheck);
  const data="data" in value?value.data:undefined;
  const operations={create:"aliasAdded",edit:"aliasEdited",deactivate:"aliasDeactivated"} as const;
  return <Panel title={t("aliasAudit")}>
    <p><strong>{item.label}</strong></p>
    <div className="log-actions">
      <button className="button" type="button" onClick={close}>{t("aliasCloseAudit")}</button>
      <button className="button" type="button" onClick={refresh}>{t("catalogRefresh")}</button>
    </div>
    {value.kind==="loading" && <p role="status">{t("loading")}</p>}
    {value.kind==="unknown" && <p role="status">{t("requestFailed")}</p>}
    {value.kind==="lastKnown" && <p role="status">{t("lastKnown")}: {t("requestFailed")}</p>}
    {data===null && <p>{t("aliasNotFound")}</p>}
    {data?.events.length===0 && <p>{t("jobNoEvents")}</p>}
    {data && <ol className="job-history">{data.events.map(event=><li key={event.version}>
      <strong>{t(operations[event.operation])}</strong> · {t("aliasRevision")} {event.version}
      <br/>{event.operation==="edit"?`${event.previousLabel} → ${event.label}`:event.label}
      <br/>{new Date(event.createdAt).toLocaleString(locale)}
      <br/>{t("aliasActor")}: <code>{event.actorId}</code>
      <br/>{t("logRequestId")}: <code>{event.requestId}</code>
    </li>)}</ol>}
    <div className="log-actions">
      {before!==null && <button className="button" type="button" onClick={()=>setBefore(null)}>{t("jobNewestEvents")}</button>}
      {data?.next && <button className="button" type="button" onClick={()=>setBefore(data.next)}>{t("jobOlderEvents")}</button>}
    </div>
  </Panel>;
}

function AliasEditor({draft,t,busy,submitting,missing,latest,update,cancel,submit}:{
  draft:Draft;t:Translate;busy:boolean;submitting:boolean;missing:boolean;latest:ConsoleAlias|undefined;
  update:(draft:Draft)=>void;cancel:()=>void;submit:()=>void;
}){
  const heading={create:"aliasAdd",edit:"aliasEdit",deactivate:"aliasDeactivate"} as const;
  const superseded=draft.mode!=="create" && latest && draft.original.version!==latest.version;
  const invalid=draft.mode!=="deactivate" && !validAliasLabel(draft.label);
  return <section aria-labelledby="alias-editor" className="alias-editor">
    <h3 id="alias-editor">{t(heading[draft.mode])}</h3>
    <form className="transform-form" onSubmit={event=>{event.preventDefault();submit();}}>
      {draft.mode==="deactivate"?<p>{t("aliasDeactivateImpact")} <strong>{draft.original.label}</strong></p>:
        <label>{t("aliasLabel")}<input type="text" autoFocus value={draft.label} disabled={busy}
          onChange={event=>update({...draft,label:event.target.value})} maxLength={240} required
          aria-describedby="alias-label-format" aria-invalid={draft.label.length>0 && invalid}/>
          <small id="alias-label-format">{t("aliasLabelFormat")}</small></label>}
      {superseded && <div role="status" className="resource-state">
        <p>{t("aliasStaleDraft")}</p>
        <p>{t("aliasCurrentValue")}: <strong>{latest.label}</strong> · {t("aliasRevision")} {latest.version}</p>
        {latest.active && <button className="button" type="button" disabled={busy}
          onClick={()=>update({...draft,original:latest})}>{t("aliasReviewLatest")}</button>}
      </div>}
      {missing && <p role="status">{t("aliasNoLongerEditable")}</p>}
      <div className="log-actions">
        <button className="button" type="button" autoFocus={draft.mode==="deactivate"}
          disabled={submitting} onClick={cancel}>{t("aliasCancel")}</button>
        <button className="button primary" type="submit" disabled={busy || missing || !!superseded || invalid}>
          {t(draft.mode==="deactivate"?"aliasConfirmDeactivate":"aliasSave")}
        </button>
      </div>
    </form>
  </section>;
}

function AliasesForTarget({scope,after,t,locale,csrf,authBusy,recheck}:Props & {scope:AliasScope;after:string|null}){
  const load=useCallback((signal:AbortSignal)=>api.list(signal,scope,after),[scope,after]);
  const {value,refresh}=useSnapshot(load,undefined,recheck);
  const data="data" in value?value.data:undefined;
  const [draft,setDraft]=useState<Draft|null>(null);
  const [receipt,setReceipt]=useState<Receipt|null>(null);
  const [audit,setAudit]=useState<ConsoleAlias|null>(null);
  const [submitting,setSubmitting]=useState(false);
  const [error,setError]=useState<MessageKey|null>(null);
  const inFlight=useRef<AbortController|null>(null);
  useEffect(()=>()=>inFlight.current?.abort(),[]);
  const canWrite=value.kind==="current" && !!data && !authBusy && !submitting;
  const latest=draft && draft.mode!=="create"?data?.items.find(item=>item.id===draft.original.id):undefined;
  const missing=!!draft && draft.mode!=="create" && value.kind==="current" && !latest?.active;

  function start(next:Draft|null){
    setError(null);
    setReceipt(null);
    setDraft(next);
  }

  async function save(){
    if(!draft || !canWrite || inFlight.current || missing)return;
    if(draft.mode!=="create" && latest?.version!==draft.original.version)return;
    if(draft.mode!=="deactivate" && !validAliasLabel(draft.label))return;
    const controller=new AbortController();
    inFlight.current=controller;
    setSubmitting(true);
    setError(null);
    try {
      const result=draft.mode==="create"?await api.create(scope,draft.label,csrf,controller.signal):
        await api.change(draft.original,draft.mode==="deactivate"?null:draft.label,csrf,controller.signal);
      if(controller.signal.aborted)return;
      setReceipt(result);
      setDraft(null);
      setAudit(current=>current?.id===result.item.id?result.item:current);
      refresh();
    } catch(error){
      if(controller.signal.aborted)return;
      if(error instanceof ConsoleAuthError && error.kind==="unauthorized"){recheck();return;}
      if(error instanceof AliasActionError && (error.reason==="conflict" || error.reason==="missing"))refresh();
      setError(error instanceof AliasActionError?errors[error.reason]:"aliasUnconfirmed");
    } finally {
      inFlight.current=null;
      if(!controller.signal.aborted)setSubmitting(false);
    }
  }

  return <>
    <Panel title={data?.name??t("aliases")}>
      <div className="log-actions">
        <Link className="button" to={catalogHref(new URLSearchParams(),{view:"categories",item:scope.category_id})}>{t("aliasViewCategory")}</Link>
        <button className="button" type="button" onClick={refresh}>{t("catalogRefresh")}</button>
      </div>
      <p>{t("aliasScope")}: <code>{scope.category_id}</code>{scope.attribute_id && <> · <code>{scope.attribute_id}</code></>}</p>
      {value.kind==="loading" && <p role="status">{t("loading")}</p>}
      {value.kind==="unknown" && <p role="status">{t("aliasUnavailable")}</p>}
      {value.kind==="lastKnown" && <p role="status">{t("lastKnown")}: {t("aliasUnavailable")}</p>}
      {data===null && <p role="status">{t("aliasNotFound")}</p>}
      {data && <>
        <h3>{t("aliasLegacy")}</h3>
        <p>{t("aliasReadOnly")}</p>
        {data.legacy.length?<ul className="catalog-evidence">{data.legacy.map((label,index)=><li key={`${index}-${label}`}>{label}</li>)}</ul>:
          <p>{t("aliasEmpty")}</p>}
        {data.legacyTruncated && <p>{t("aliasLegacyTruncated")}</p>}
        <h3>{t("aliasAdministrator")}</h3>
        <p>{t("aliasEmbeddingNote")}</p>
        <button className="button" type="button" disabled={!canWrite || !!draft}
          onClick={()=>start({mode:"create",label:""})}>{t("aliasAdd")}</button>
      </>}
      {draft && <AliasEditor draft={draft} t={t} busy={!canWrite} submitting={submitting} missing={missing} latest={latest}
        update={next=>{setError(null);setDraft(next);}} cancel={()=>start(null)} submit={()=>void save()}/>}
      {submitting && <p role="status">{t("aliasSaving")}</p>}
      {error && <p role="alert" className="auth-error">{t(error)}</p>}
      {receipt && <div className="resource-state">
        <p role="status">{t("aliasSaved")}: <strong>{receipt.item.label}</strong> · {t("logRequestId")}: <code>{receipt.requestId}</code></p>
        <button className="button" type="button" onClick={()=>setAudit(receipt.item)}>{t("aliasAudit")}</button>
      </div>}
      {data && (data.items.length?<ul className="alias-list">{data.items.map(item=><li key={item.id}>
        <strong className="alias-label">{item.label}</strong> · {t(item.active?"aliasActive":"aliasInactive")}
        <br/>{t("aliasNormalized")}: <code>{item.normalized}</code>
        <br/>{t("aliasRevision")} {item.version} · {new Date(item.updatedAt).toLocaleString(locale)}
        <div className="log-actions">
          {item.active && <>
            <button className="button" type="button" disabled={!canWrite || !!draft}
              onClick={()=>start({mode:"edit",original:item,label:item.label})}>{t("aliasEdit")}</button>
            <button className="button" type="button" disabled={!canWrite || !!draft}
              onClick={()=>start({mode:"deactivate",original:item})}>{t("aliasDeactivate")}</button>
          </>}
          <button className="button" type="button" onClick={()=>setAudit(item)}>{t("aliasAudit")}</button>
        </div>
      </li>)}</ul>:<p>{t("aliasEmpty")}</p>)}
      <div className="log-actions">
        {after && <Link className="button" to={aliasesHref(scope)}>{t("catalogFirstPage")}</Link>}
        {data?.next && <Link className="button" to={aliasesHref(scope,data.next)}>{t("catalogNextPage")}</Link>}
      </div>
    </Panel>
    {audit && <AliasAudit key={`${audit.id}:${audit.version}`} item={audit} t={t} locale={locale} recheck={recheck} close={()=>setAudit(null)}/>}
  </>;
}

export function Aliases(props:Props) {
  const [params]=useSearchParams();
  const {scope,after}=aliasesLocation(params);
  const key=scope?aliasesHref(scope):"no-scope";
  return <div className="system-logs">
    <TargetSelector key={key} scope={scope} t={props.t}/>
    {scope?<AliasesForTarget key={`${key}|${after??""}`} {...props} scope={scope} after={after}/>:
      <Panel title={props.t("aliases")}><p>{props.t("aliasTargetHint")}</p></Panel>}
  </div>;
}
