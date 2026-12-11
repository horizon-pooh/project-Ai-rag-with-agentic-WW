import {useEffect,useRef,useState,type FormEvent,type ReactNode} from "react";
import {ConsoleAuthError} from "../auth/console-auth-api.ts";
import {Panel} from "../../shared/components.tsx";
import {createConsoleTransformationApi,parsePriceFile,parseTransformArticles,priceFileLimit,TransformationError,
  type DocumentPreview,type PricePreview} from "./console-transformation-api.ts";
import type {Locale,MessageKey,Translate} from "../../shared/i18n.ts";

const api=createConsoleTransformationApi();
type Review=PricePreview|DocumentPreview;
type Receipt=Awaited<ReturnType<typeof api.apply>>;
type Operation="sync"|"transform";
type Props={t:Translate;locale:Locale;csrf:string;authBusy:boolean;recheck:()=>void};
type Pending="preview"|"apply";
const errors={forbidden:"authForbidden",conflict:"transformConflict",rejected:"transformRejected",unavailable:"transformUnavailable"} as const;

function useCatalogReview<T extends Review>(mode:Operation,{csrf,recheck,authBusy}:Props) {
  const [review,setReview]=useState<T|null>(null);
  const [pending,setPending]=useState<Pending|null>(null);
  const [receipt,setReceipt]=useState<Receipt|null>(null);
  const [error,setError]=useState<MessageKey|null>(null);
  const [expired,setExpired]=useState(false);
  const inFlight=useRef<AbortController|null>(null);
  useEffect(()=>()=>inFlight.current?.abort(),[]);
  useEffect(()=>{
    if(!review)return;
    const deadline=Date.parse(review.expiresAt)-Date.now();
    if(deadline<=0){setExpired(true);return;}
    const timer=setTimeout(()=>setExpired(true),deadline);
    return ()=>clearTimeout(timer);
  },[review]);

  function invalidate() {
    setReview(null);
    setReceipt(null);
    setError(null);
    setExpired(false);
  }

  async function run(action:Pending,operation:(signal:AbortSignal)=>Promise<void>) {
    if(authBusy || inFlight.current)return;
    const controller=new AbortController();
    inFlight.current=controller;
    setPending(action);
    setError(null);
    try {await operation(controller.signal);}
    catch(error){
      if(controller.signal.aborted)return;
      if(error instanceof ConsoleAuthError && error.kind==="unauthorized"){invalidate();recheck();return;}
      if(error instanceof TransformationError && error.reason==="conflict")invalidate();
      setError(error instanceof TransformationError?errors[error.reason]:
        action==="apply"?"transformApplyUnconfirmed":"requestFailed");
    } finally {
      inFlight.current=null;
      if(!controller.signal.aborted)setPending(null);
    }
  }

  function preview(load:(signal:AbortSignal)=>Promise<T>) {
    void run("preview",async signal=>{
      invalidate();
      const reviewed=await load(signal);
      if(!signal.aborted)setReview(reviewed);
    });
  }

  function apply(){
    if(!review || expired || receipt || !review.changed)return;
    void run("apply",async signal=>{
      const result=await api.apply(mode,review,csrf,signal);
      if(!signal.aborted)setReceipt(result);
    });
  }

  return {review,receipt,expired,pending,error,busy:authBusy || pending!==null,invalidate,preview,apply};
}

export function useReadinessDocumentReview(props:Props){
  const tool=useCatalogReview<DocumentPreview>("transform",props);
  return {...tool,previewSelected:(ids:number[])=>tool.preview(signal=>api.previewDocuments(ids,props.csrf,signal,true))};
}

export function ReadinessDocumentReview({tool,t,locale}:{
  tool:ReturnType<typeof useReadinessDocumentReview>;t:Translate;locale:Locale;
}){
  return <ReviewPanel {...tool} t={t} locale={locale} action="transformApply">
    {tool.review && <DocumentDiff preview={tool.review} t={t}/>}
  </ReviewPanel>;
}

function ReviewPanel({review,receipt,error,expired,pending,busy,apply,locale,t,action,children}:{
  review:Review|null;receipt:Receipt|null;error:MessageKey|null;expired:boolean;pending:Pending|null;
  busy:boolean;apply:()=>void;locale:Locale;t:Translate;action:"syncApply"|"transformApply";children:ReactNode;
}){
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{if(review)heading.current?.focus({preventScroll:true});},[review]);
  return <>
    {pending && <p role="status">{t(pending==="preview"?"transformPreviewing":"transformApplying")}</p>}
    {error && <p role="alert" className="auth-error">{t(error)}</p>}
    {review && <section className="transform-review" aria-label={t("transformReview")}>
      <h3 ref={heading} tabIndex={-1}>{t("transformReview")}</h3>
      <p>{t("transformReviewCount")}: {review.changed} · {t("logRequestId")}: <code>{review.requestId}</code></p>
      {children}
      {receipt?<div role="status" className="resource-state">
        <strong>{t(receipt.changed===0?"transformNoChanges":"transformApplied")}</strong>
        <p>{t("transformAppliedCount")}: {receipt.changed} · {t("logRequestId")}: <code>{receipt.requestId}</code></p>
        {receipt.replayed && <p>{t("transformReplay")}</p>}
      </div>:<>
        <p>{t("transformExpires")}: {new Date(review.expiresAt).toLocaleString(locale)}</p>
        {expired && <p role="status">{t("transformExpired")}</p>}
        {!review.changed && <p role="status">{t("transformNoChanges")}</p>}
        <button className="button primary" type="button" disabled={busy || expired || review.changed===0}
          onClick={apply}>{t(action)}</button>
      </>}
    </section>}
  </>;
}

export function PriceSyncPanel(props:Props) {
  const {t,csrf}=props;
  const tool=useCatalogReview<PricePreview>("sync",props);
  const [draft,setDraft]=useState("");
  const [fileError,setFileError]=useState(false);
  const [reading,setReading]=useState(false);
  const fileVersion=useRef(0);
  const input=parsePriceFile(draft);
  useEffect(()=>()=>{fileVersion.current++;},[]);

  function edit(value:string) {
    fileVersion.current++;
    setDraft(value);
    setReading(false);
    setFileError(false);
    tool.invalidate();
  }

  async function pick(file:File){
    edit("");
    const selected=fileVersion.current;
    if(file.size>priceFileLimit){setFileError(true);return;}
    setReading(true);
    try {
      const value=await file.text();
      if(fileVersion.current===selected)setDraft(value);
    } catch {
      if(fileVersion.current===selected)setFileError(true);
    } finally {
      if(fileVersion.current===selected)setReading(false);
    }
  }

  function preview(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(input && !reading)tool.preview(signal=>api.previewPrices(input,csrf,signal));
  }

  return <Panel title={t("syncTab")}>
    <p>{t("syncIntro")}</p>
    <form className="transform-form" onSubmit={preview}>
      <label>{t("syncChooseFile")}
        <input type="file" accept=".json,application/json" disabled={tool.busy} onChange={event=>{
          const file=event.currentTarget.files?.[0];
          event.currentTarget.value="";
          if(file)void pick(file);
        }}/>
      </label>
      <label>{t("syncJson")}<textarea className="json-input" rows={6} spellCheck={false}
        value={draft} disabled={tool.busy} onChange={event=>edit(event.target.value)} aria-invalid={!!draft.trim() && !input}
        aria-describedby="sync-format"/></label>
      <p id="sync-format">{t("syncFormat")}</p>
      {reading && <p role="status">{t("syncReading")}</p>}
      {(fileError || (!!draft.trim() && !input)) && <p role="alert" className="auth-error">{t("syncInvalidFile")}</p>}
      <div className="log-actions"><button className="button" type="submit" disabled={!input || tool.busy || reading}>{t("transformPreview")}</button></div>
    </form>
    <ReviewPanel {...props} {...tool} action="syncApply">
      <p>{t("syncImpact")}</p>
      <div className="trace-table" tabIndex={0} aria-label={t("syncPreviewPrices")}>
        <table>
          <caption>{t("syncPreviewPrices")}</caption>
          <thead><tr><th scope="col">{t("traceArticle")}</th><th scope="col">{t("traceCategoryId")}</th>
            <th scope="col">{t("syncOldPrice")}</th><th scope="col">{t("syncNewPrice")}</th><th scope="col">{t("jobStatus")}</th></tr></thead>
          <tbody>{tool.review?.changes.map(item=><tr key={item.article_id}>
            <th scope="row">{item.article_id}</th><td>{item.category_id}</td>
            <td>{item.previous_price} THB</td><td>{item.price} THB</td>
            <td>{t(item.price===item.previous_price?"transformUnchanged":"transformChanged")}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </ReviewPanel>
  </Panel>;
}

function DocumentDiff({preview,t}:{preview:DocumentPreview;t:Translate}){
  const status={new:"transformNew",changed:"transformChanged",unchanged:"transformUnchanged"} as const;
  return <>
    <details className="transform-detail">
      <summary>{t("transformMapping")}</summary>
      <p>{t("transformEmbeddingFields")}: <code>{preview.mapping.embeddingFields.join(", ")}</code></p>
      <p>{t("transformKeywordFields")}: <code>{preview.mapping.keywordOnlyFields.join(", ")}</code></p>
    </details>
    {preview.items.map(item=><details className="transform-detail" key={item.id}>
      <summary>{item.id} · {item.categoryId} · {t(status[item.status])}</summary>
      <p>{t("transformDiff")}: {item.changedFields.length?<code>{item.changedFields.join(", ")}</code>:t("transformNoChanges")}</p>
      <details className="transform-detail"><summary>{t("transformRaw")}</summary>
        <pre className="log-json">{JSON.stringify(item.raw,null,2)}</pre></details>
      <div className="log-panels transform-documents">
        <div><h4>{t("transformBefore")}</h4>{item.before?
          <pre className="log-json">{JSON.stringify(item.before,null,2)}</pre>:<p>{t("catalogDocumentMissing")}</p>}</div>
        <div><h4>{t("transformOutput")}</h4><pre className="log-json">{JSON.stringify(item.output,null,2)}</pre></div>
      </div>
    </details>)}
  </>;
}

export function DocumentTransformPanel(props:Props){
  const {t,csrf}=props;
  const tool=useCatalogReview<DocumentPreview>("transform",props);
  const [draft,setDraft]=useState("");
  const ids=parseTransformArticles(draft);
  function preview(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(ids)tool.preview(signal=>api.previewDocuments(ids,csrf,signal));
  }
  return <Panel title={t("transformTab")}>
    <p>{t("transformIntro")}</p>
    <form className="transform-form" onSubmit={preview}>
      <label>{t("transformArticles")}<input value={draft} maxLength={100} placeholder="100000, 100001" disabled={tool.busy}
        aria-invalid={!!draft.trim() && !ids} aria-describedby="transform-article-format"
        onChange={event=>{setDraft(event.target.value);tool.invalidate();}}/></label>
      <p id="transform-article-format">{t("transformArticleFormat")}</p>
      {!!draft.trim() && !ids && <p role="alert" className="auth-error">{t("transformInvalidArticles")}</p>}
      <div className="log-actions"><button className="button" type="submit" disabled={!ids || tool.busy}>{t("transformPreview")}</button></div>
    </form>
    <ReviewPanel {...props} {...tool} action="transformApply">
      <p>{t("transformImpact")}</p>
      {tool.review && <DocumentDiff preview={tool.review} t={t}/>}
    </ReviewPanel>
  </Panel>;
}
