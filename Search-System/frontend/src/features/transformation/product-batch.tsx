import {useState,type FormEvent} from "react";
import {Panel} from "../../shared/components.tsx";
import type {Locale,Translate} from "../../shared/i18n.ts";
import type {BatchKind} from "./console-jobs-api.ts";

const maxBatchSize=10;
const defaultBatchSize=10;
const validBatchSize=(size:number)=>Number.isInteger(size) && size>=1 && size<=maxBatchSize;
const validBatchCount=(count:number)=>Number.isSafeInteger(count) && count>=1;
const settingsKey=(kind:BatchKind)=>`search-console.batch-size.${kind}`;
export function ProductBatch({kind,total,enabled,busy,start,t,locale}:{
  kind:BatchKind;total:number|null;enabled:boolean;busy:boolean;
  start:(count:number,size:number)=>void;t:Translate;locale:Locale;
}){
  const [{size,batchCount},setSettings]=useState(()=>{
    const defaults={size:defaultBatchSize,batchCount:1};
    try {
      const stored:unknown=JSON.parse(localStorage.getItem(settingsKey(kind))??"null");
      if(typeof stored==="number")return {...defaults,size:validBatchSize(stored)?stored:defaults.size};
      if(!stored || typeof stored!=="object" || !("size" in stored) || !("batchCount" in stored))return defaults;
      const {size,batchCount}=stored;
      return {
        size:typeof size==="number" && validBatchSize(size)?size:defaults.size,
        batchCount:typeof batchCount==="number" && validBatchCount(batchCount)?batchCount:defaults.batchCount,
      };
    } catch {return defaults;}
  });
  const [draft,setDraft]=useState<{size:string;batchCount:string}|null>(null);
  const [saveFailed,setSaveFailed]=useState(false);
  const [confirm,setConfirm]=useState<number|null>(null);
  const project=kind==="transform";
  const available=enabled && total!==null && total>0 && !busy;
  const plannedTotal=Math.min(total??0,size*batchCount);
  const plannedBatches=total===null?batchCount:Math.ceil(plannedTotal/size);
  const draftValid=draft!==null && validBatchSize(Number(draft.size)) && validBatchCount(Number(draft.batchCount));

  function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!draft || !draftValid)return;
    const settings={size:Number(draft.size),batchCount:Number(draft.batchCount)};
    try {
      localStorage.setItem(settingsKey(kind),JSON.stringify(settings));
      setSettings(settings);
      setDraft(null);
    } catch {setSaveFailed(true);}
  }

  return <Panel title={t(kind==="transform"?"batchDocuments":"batchEmbeddings")}>
    <p>{t(project?"batchProjectDocumentsIntro":"batchProjectEmbeddingsIntro")}</p>
    {total!==null && <p><strong>{total.toLocaleString(locale)}</strong> {t(project?"batchProjectDocumentsRemaining":"batchRemaining")}</p>}
    {total===0 && <p role="status">{t("batchNothing")}</p>}
    <div className="log-actions batch-settings-summary">
      <span>{t("batchSize")}: <strong>{size.toLocaleString(locale)}</strong></span>
      <span>{t("batchCount")}: <strong>{batchCount.toLocaleString(locale)}</strong></span>
      <button className="button" type="button" aria-expanded={draft!==null} disabled={busy || confirm!==null}
        onClick={()=>{
          setDraft(draft===null?{size:String(size),batchCount:String(batchCount)}:null);
          setSaveFailed(false);
        }}>{t("batchSettings")}</button>
    </div>
    {draft!==null?<form className="batch-settings-form" onSubmit={save}>
      <div className="log-filters">
        <label>{t("batchSize")}<input type="number" min={1} max={maxBatchSize} step={1} required
          value={draft.size} onChange={event=>{setDraft({...draft,size:event.currentTarget.value});setSaveFailed(false);}}/></label>
        <label>{t("batchCount")}<input type="number" min={1} max={Number.MAX_SAFE_INTEGER} step={1} required
          value={draft.batchCount} onChange={event=>{setDraft({...draft,batchCount:event.currentTarget.value});setSaveFailed(false);}}/></label>
      </div>
      <p>{t("batchSizeHelp")}</p>
      {saveFailed && <p role="alert">{t("batchSettingsError")}</p>}
      <div className="log-actions">
        <button className="button primary" type="submit" disabled={!draftValid}>{t("batchSaveSettings")}</button>
        <button className="button" type="button" onClick={()=>setDraft(null)}>{t("batchBack")}</button>
      </div>
    </form>:confirm===null?<div className="log-actions batch-operation-actions">
      <button className="button primary" type="button" disabled={!available}
        onClick={()=>setConfirm(plannedTotal)}>{t("batchCreatePlanned")} {plannedBatches.toLocaleString(locale)} {t("batchUnits")}</button>
      <button className="button" type="button" disabled={!available} onClick={()=>setConfirm(total)}>{t(project?"batchProjectDocumentsAll":"batchCreateAll")}</button>
    </div>:<section className="transform-review">
      <h3>{t("batchConfirmTitle")}</h3>
      <p>{t("batchAmount")}: <strong>{confirm.toLocaleString(locale)}</strong>
        {" · "}{Math.ceil(confirm/size).toLocaleString(locale)} {t("batchUnits")}</p>
      <p>{t("batchRunsOnServer")}</p>
      <div className="log-actions">
        <button className="button" type="button" onClick={()=>setConfirm(null)}>{t("batchBack")}</button>
        <button className="button primary" type="button" disabled={!available || confirm>(total??0)}
          onClick={()=>{setConfirm(null);start(confirm,size);}}>{t("batchConfirm")}</button>
      </div>
    </section>}
  </Panel>;
}
