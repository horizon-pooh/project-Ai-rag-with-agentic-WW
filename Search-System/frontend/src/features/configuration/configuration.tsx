import {useCallback,useEffect,useRef,useState,type FormEvent} from "react";
import {Link,useSearchParams} from "react-router-dom";
import {Panel} from "../../shared/components.tsx";
import {ConsoleAuthError} from "../auth/console-auth-api.ts";
import {activationReview,configurationHref,configurationKeys,configurationTab,configurationTabs,ConfigurationActionError,
  createConsoleConfigurationApi,type ActivationReview,type ConfigurationKey} from "./console-configuration-api.ts";
import {useSnapshot} from "../monitoring/console-monitoring-hooks.tsx";
import {ConfigurationDiff,ConfigurationFacts,ConfigurationSummary,ConfigurationValidation,ConfigurationVersions,
  ConfirmActivation,EditableSettings} from "./configuration-panels.tsx";
import type {Locale,MessageKey,Translate} from "../../shared/i18n.ts";

const api=createConsoleConfigurationApi();
const tabs={search:"configSearch",database:"configConnections",cache:"configCache",worker:"configWorker",
  history:"configHistory",versions:"configVersions"} as const;
const errors={conflict:"configConflict",forbidden:"authForbidden",rejected:"configRejected",unavailable:"requestFailed",
  missing:"configMissingVersion"} as const;
type Edit={id:string;revision:number;inputs:Record<ConfigurationKey,string>};
type DiscardReview={discard:{id:string;revision:number}};
type Receipt={label:MessageKey;requestId:string};
type Action=(signal:AbortSignal)=>Promise<{requestId:string}>;

export function Configuration({t,locale,csrf,authBusy,recheck}:{
  t:Translate;locale:Locale;csrf:string;authBusy:boolean;recheck:()=>void;
}){
  const [params]=useSearchParams();
  const tab=configurationTab(params);
  const [epoch,setEpoch]=useState(0);
  const load=useCallback(async(signal:AbortSignal)=>({epoch,snapshot:await api.read(signal)}),[epoch]);
  const {value,refresh}=useSnapshot(load,4_000,recheck);
  const snapshot="data" in value?value.data.snapshot:null;
  const [edit,setEdit]=useState<Edit|null>(null);
  const [intent,setIntent]=useState<ActivationReview|DiscardReview|null>(null);
  const [sending,setSending]=useState(false);
  const [error,setError]=useState<MessageKey|null>(null);
  const [receipt,setReceipt]=useState<Receipt|null>(null);
  const pendingRef=useRef<AbortController|null>(null);
  useEffect(()=>()=>pendingRef.current?.abort(),[]);
  const draft=snapshot?.draft;
  const activation=snapshot?.activation;
  const waiting=!!activation && !activation.completedAt;
  const current=value.kind==="current" && value.data.epoch===epoch;
  const busy=authBusy || sending;
  const allowed=current && !busy && !waiting;
  const staleEdit=!!edit && (edit.id!==draft?.id || edit.revision!==draft?.revision);
  const availableReview=snapshot?activationReview(snapshot):null;
  const discard=intent && "discard" in intent?intent.discard:null;
  const review=intent && "versionId" in intent?intent:null;
  const canDiscard=allowed && discard?.id===draft?.id && discard?.revision===draft?.revision;
  const canConfirm=allowed && !!availableReview && !edit && !!review &&
    JSON.stringify(availableReview)===JSON.stringify(review);

  async function mutate(label:MessageKey,action:Action,onSuccess?:()=>void) {
    if(!allowed || pendingRef.current)return;
    const controller=new AbortController();
    pendingRef.current=controller;
    setSending(true);setError(null);setReceipt(null);
    try {
      const result=await action(controller.signal);
      if(controller.signal.aborted)return;
      onSuccess?.();
      setReceipt({label,requestId:result.requestId});
    } catch(error){
      if(controller.signal.aborted)return;
      setIntent(null);
      if(error instanceof ConsoleAuthError && error.kind==="unauthorized"){recheck();return;}
      setError(error instanceof ConfigurationActionError?errors[error.reason]:"configUnconfirmed");
    } finally {
      pendingRef.current=null;
      if(!controller.signal.aborted){
        setEpoch(previous=>previous+1);
        setSending(false);
      }
    }
  }

  function beginEdit(){
    if(!draft || !allowed)return;
    const {settings}=draft;
    setEdit({id:draft.id,revision:draft.revision,inputs:{
      catalog_pool_max:String(settings.catalog_pool_max),query_cache_ttl_ms:String(settings.query_cache_ttl_ms),
      query_cache_max_entries:String(settings.query_cache_max_entries),
    }});
    setIntent(null);
  }

  const validInputs=edit && configurationKeys.every(key=>{
    const text=edit.inputs[key];
    return /^-?\d+$/.test(text) && Math.abs(Number(text))<=1_000_000;
  });
  const changed=edit && draft && configurationKeys.some(key=>Number(edit.inputs[key])!==draft.settings[key]);
  function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!edit || !validInputs || !changed || staleEdit)return;
    void mutate("configSaved",signal=>api.edit(edit,{
      catalog_pool_max:Number(edit.inputs.catalog_pool_max),query_cache_ttl_ms:Number(edit.inputs.query_cache_ttl_ms),
      query_cache_max_entries:Number(edit.inputs.query_cache_max_entries),
    },csrf,signal),()=>setEdit(null));
  }

  const group=tab==="database" || tab==="cache"?tab:null;
  return <div className="system-logs configuration">
    <nav className="log-actions catalog-tabs" aria-label={t("configuration")}>
      {configurationTabs.map(item=><Link key={item} className="button" to={configurationHref(item)}
        onClick={()=>{if(!sending)setIntent(null);}} aria-current={tab===item?"page":undefined}>{t(tabs[item])}</Link>)}
    </nav>
    <div className="log-actions">
      <button className="button" type="button" onClick={refresh}>{t("catalogRefresh")}</button>
      {snapshot && !draft && <button className="button primary" type="button" disabled={!allowed || !!edit}
        onClick={()=>void mutate("configDraftOpened",signal=>api.create(csrf,signal))}>{t("configOpenDraft")}</button>}
    </div>
    {(value.kind==="loading" || (value.kind==="current" && !current)) && <p role="status">{t("loading")}</p>}
    {value.kind==="unknown" && <p role="status">{t("requestFailed")}</p>}
    {value.kind==="lastKnown" && <p role="status">{t("lastKnown")}: {t("requestFailed")}</p>}
    {sending && <p role="status">{t("configSending")}</p>}
    {error && <p role="alert" className="auth-error">{t(error)}</p>}
    {receipt && <p role="status" className="resource-state">{t(receipt.label)} · {t("logRequestId")}: <code>{receipt.requestId}</code></p>}
    {snapshot && <>
      <ConfigurationSummary snapshot={snapshot} t={t} locale={locale}/>
      <ConfigurationFacts tab={tab} snapshot={snapshot} t={t}/>
      {edit && <Panel title={t("configUnsaved")}>
        {staleEdit && <p role="status">{t("configStaleEdit")}</p>}
        {!group && <p>{t("configContinueEdit")} · <Link to={configurationHref("database")}>{t("configConnections")}</Link>
          {" · "}<Link to={configurationHref("cache")}>{t("configCache")}</Link></p>}
        <button className="button" type="button" onClick={()=>setEdit(null)} disabled={busy}>{t("configCancelEdit")}</button>
      </Panel>}
      {group && <form onSubmit={save}>
        <fieldset className="configuration-editor" disabled={!allowed || staleEdit}>
          <EditableSettings group={group} snapshot={snapshot} inputs={edit?.inputs??null} t={t}
            update={(key,value)=>setEdit(current=>current?{...current,inputs:{...current.inputs,[key]:value}}:null)}/>
          {(draft || edit) && <div className="log-actions">
            {edit?<button key="save" className="button primary" type="submit" disabled={!validInputs || !changed}>{t("configSaveDraft")}</button>:
              <button key="edit" className="button" type="button" onClick={beginEdit}>{t("configEditDraft")}</button>}
            <Link to={configurationHref("versions")}>{t("configVersions")}</Link>
          </div>}
        </fieldset>
      </form>}
      {tab==="versions" && <>
        <Panel title={t("configDiffTitle")}>
          <ConfigurationDiff changes={snapshot.diff} t={t}/>
          {draft && <>
            <ConfigurationValidation snapshot={snapshot} t={t}/>
            {!snapshot.activationSupported && <p>{t("configActivationUnsupported")}</p>}
            <div className="log-actions">
              <button className="button" type="button" disabled={!allowed || !!edit || !!intent}
                onClick={()=>void mutate("configChecked",signal=>api.draftAction(draft,"validate",csrf,signal))}>{t("configValidate")}</button>
              <button className="button" type="button" disabled={!allowed || !!edit || !!intent}
                onClick={()=>setIntent({discard:{id:draft.id,revision:draft.revision}})}>{t("configDiscard")}</button>
              <button className="button primary" type="button" disabled={!allowed || !!edit || !!intent || !availableReview}
                onClick={()=>setIntent(availableReview)}>{t("configReview")}</button>
            </div>
          </>}
          {discard && <div className="resource-state configuration-confirm">
              <p>{t("configDiscardHelp")}</p>
              {!canDiscard && !busy && <p role="status">{t("configReviewChanged")}</p>}
              <button className="button" type="button" disabled={busy} onClick={()=>setIntent(null)}>{t("configCancel")}</button>
              {" "}<button className="button" type="button" disabled={!canDiscard}
                onClick={()=>{if(canDiscard)void mutate("configDiscarded",signal=>api.draftAction(discard,"discard",csrf,signal),()=>setIntent(null));}}>
                {t("configConfirmDiscard")}
              </button>
          </div>}
          {review && <ConfirmActivation key={JSON.stringify(review)} review={review} t={t} busy={busy}
            available={canConfirm} cancel={()=>setIntent(null)} confirm={()=>{
              if(canConfirm)void mutate("configActivationQueued",signal=>api.activate(review,csrf,signal),()=>setIntent(null));
            }}/>}
        </Panel>
        <ConfigurationVersions historyEpoch={epoch} t={t} locale={locale} recheck={recheck}
          canRestore={allowed && !draft && !edit && !intent}
          restore={id=>void mutate("configDraftOpened",signal=>api.restore(id,csrf,signal))}/>
      </>}
    </>}
  </div>;
}
