import {useEffect,useState} from "react";
import {ArrowRight,Braces,LockKeyhole,Search} from "lucide-react";
import {Link,Navigate,Route,Routes} from "react-router-dom";
import {Brand,LanguageSwitch,PageHeader,Panel,ResourceBadge,ResourceState,useResource} from "./components.tsx";
import {ConsoleShell,PageIcon} from "./console-shell.tsx";
import {isLocale,translate,type Locale,type MessageKey,type Translate} from "./i18n.ts";
import {pages,type ConsolePage} from "./navigation.ts";

const localeKey="search-console.locale";
const sample='{\n  "query": "ทีวี",\n  "limit": 5\n}';
const dependencies:readonly MessageKey[]=["api","database","embedding","worker"];

function initialLocale():Locale {
  try {
    const stored=localStorage.getItem(localeKey);
    if(isLocale(stored))return stored;
  } catch { /* Storage may be blocked in preview environments. */ }
  return "en";
}

function LoginPreview({locale,setLocale,t}:{locale:Locale;setLocale:(locale:Locale)=>void;t:Translate}){
  return <main className="login-screen">
    <div className="login-toolbar"><Brand/><LanguageSwitch locale={locale} setLocale={setLocale} t={t}/></div>
    <section className="login-card">
      <div className="login-mark"><LockKeyhole size={23} aria-hidden="true"/></div>
      <PageHeader title={t("login")} description={t("loginIntro")} eyebrow={t("preview")}/>
      <p className="login-notice">{t("loginNotice")}</p>
      <Link to="/overview" className="button primary">{t("explore")}<ArrowRight size={17} aria-hidden="true"/></Link>
    </section>
  </main>;
}

function Overview({t}:{t:Translate}){
  const state=useResource();
  return <div className="page-grid">
    <Panel title={t("availability")}>
      <p className="muted panel-note">{t("notConnected")}</p>
      <ul className="dependency-list">
        {dependencies.map(key=><li key={key}><span>{t(key)}</span><ResourceBadge state={state} t={t}/></li>)}
      </ul>
      <p className="panel-caption">{t("noSample")}</p>
    </Panel>
    <Panel title={t("shortcuts")}>
      <div className="shortcuts">{pages.filter(page=>["playground","requests","catalog","configuration"].includes(page.id))
        .map(page=><Link className="shortcut" key={page.id} to={page.path}><PageIcon page={page}/>{t(page.title)}
          <ArrowRight size={16} aria-hidden="true"/></Link>)}</div>
    </Panel>
  </div>;
}

function Playground({draft,setDraft,t}:{draft:string;setDraft:(value:string)=>void;t:Translate}){
  const state=useResource();
  return <div className="page-grid editor-grid">
    <Panel title={t("requestDraft")}>
      <label className="sr-only" htmlFor="request-draft">{t("requestDraft")}</label>
      <textarea id="request-draft" className="json-input" spellCheck={false} maxLength={64000}
        value={draft} onChange={e=>setDraft(e.currentTarget.value)} aria-describedby="draft-hint"/>
      <p className="panel-caption" id="draft-hint">{t("draftHint")}</p>
      {!draft && <button type="button" className="button" onClick={()=>setDraft(sample)}>
        <Braces size={16} aria-hidden="true"/>{t("loadExample")}
      </button>}
    </Panel>
    <Panel title={t("response")}>
      <ResourceState state={state} t={t}/>
      <p className="panel-caption">{t("responseHint")}</p>
    </Panel>
  </div>;
}

function FilterPreview({kind,value,setValue,t}:{kind:"logs"|"requests";value:string;setValue:(value:string)=>void;t:Translate}){
  const state=useResource(),isLogs=kind==="logs";
  return <Panel title={t(isLogs?"logFilter":"requestFilter")}>
    <label htmlFor={`${kind}-filter`} className="field-label">{t("filterValue")}</label>
    <div className="filters">
      <div className="search-field">
        <Search size={17} aria-hidden="true"/>
        <input id={`${kind}-filter`} value={value} onChange={e=>setValue(e.currentTarget.value)}
          maxLength={120} aria-describedby={`${kind}-hint`}/>
      </div>
      <button type="button" className="button" onClick={()=>setValue("")} disabled={!value}>{t("clearFilter")}</button>
    </div>
    <p className="panel-caption" id={`${kind}-hint`}>{t(isLogs?"logFilterHint":"filterHint")}</p>
    <ResourceState state={state} t={t}/>
  </Panel>;
}

function PendingPage({t}:{t:Translate}){
  return <Panel title={t("availability")}><ResourceState state={useResource()} t={t}/></Panel>;
}

export function App(){
  const [locale,setLocale]=useState<Locale>(initialLocale);
  const [draft,setDraft]=useState("");
  const [requestFilter,setRequestFilter]=useState("");
  const [logFilter,setLogFilter]=useState("");
  const t:Translate=(key)=>translate(locale,key);
  useEffect(()=>{
    document.documentElement.lang=locale;
    try{localStorage.setItem(localeKey,locale);}catch{/* Language still works without storage. */}
  },[locale]);
  const shell=(child:React.ReactNode)=><ConsoleShell t={t} locale={locale} setLocale={setLocale}>{child}</ConsoleShell>;
  const content=(page:ConsolePage)=>{
    switch(page.id){
      case "overview":return <Overview t={t}/>;
      case "playground":return <Playground t={t} draft={draft} setDraft={setDraft}/>;
      case "requests":return <FilterPreview t={t} kind="requests" value={requestFilter} setValue={setRequestFilter}/>;
      case "logs":return <FilterPreview t={t} kind="logs" value={logFilter} setValue={setLogFilter}/>;
      default:return <PendingPage t={t}/>;
    }
  };
  return <Routes>
    <Route path="/" element={<Navigate to="/login" replace/>}/>
    <Route path="/login" element={<LoginPreview locale={locale} setLocale={setLocale} t={t}/>}/>
    {pages.map(page=><Route key={page.id} path={page.path} element={shell(<>
      <PageHeader title={t(page.title)} description={t(page.intro)} eyebrow={t("workspace")}/>
      {content(page)}
    </>)}/>)}
    <Route path="*" element={shell(<>
      <PageHeader title={t("notFound")} description={t("notFoundIntro")}/>
      <Link className="button" to="/overview">{t("toOverview")}</Link>
    </>)}/>
  </Routes>;
}
