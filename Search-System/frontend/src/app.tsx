import {useEffect,useState} from "react";
import {ArrowRight,Braces,Search} from "lucide-react";
import {Link,Navigate,Route,Routes,useLocation} from "react-router-dom";
import {PageHeader,Panel,ResourceBadge,ResourceState,useResource} from "./components.tsx";
import {ConsoleShell,PageIcon} from "./console-shell.tsx";
import {isLocale,translate,type Locale,type MessageKey,type Translate} from "./i18n.ts";
import {pages,type ConsolePage} from "./navigation.ts";
import {AuthScreen,Login} from "./login.tsx";
import {useConsoleSession} from "./use-console-session.ts";
import {consoleReturnPath} from "./return-path.ts";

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
  const [draftOwner,setDraftOwner]=useState<string|null>(null);
  const auth=useConsoleSession();
  const {pathname,search,hash,state:routeState}=useLocation();
  const t:Translate=(key)=>translate(locale,key);
  useEffect(()=>{
    document.documentElement.lang=locale;
    try{localStorage.setItem(localeKey,locale);}catch{/* Language still works without storage. */}
  },[locale]);
  const admin=auth.state.status==="authenticated"?auth.state.session.admin:null;
  useEffect(()=>{
    if(admin && draftOwner!==admin.id){
      setDraft("");setRequestFilter("");setLogFilter("");setDraftOwner(admin.id);
    }
  },[admin,draftOwner]);
  const language={t,locale,setLocale};
  if(auth.state.status==="checking" || auth.state.status==="unavailable")
    return <AuthScreen {...language} status={auth.state.status} retry={auth.retry}/>;
  if(auth.state.status==="signed_out"){
    if(pathname!=="/login")return <Navigate to="/login" replace
      state={auth.state.explicitLogout?null:{returnTo:consoleReturnPath(pathname+search+hash)}}/>;
    return <Login {...language} expired={auth.state.expired} busy={auth.busy} authenticate={auth.login}/>;
  }
  if(pathname==="/login" || pathname==="/")
    return <Navigate to={consoleReturnPath(routeState?.returnTo)} replace/>;

  const {id,username}=auth.state.session.admin;
  const ownsDrafts=draftOwner===id;
  const logout=async()=>{
    if(await auth.logout()){
      setDraft("");setRequestFilter("");setLogFilter("");setDraftOwner(null);
    }
  };
  const content=(page:ConsolePage)=>{
    switch(page.id){
      case "overview":return <Overview t={t}/>;
      case "playground":return <Playground t={t} draft={ownsDrafts?draft:""} setDraft={setDraft}/>;
      case "requests":return <FilterPreview t={t} kind="requests" value={ownsDrafts?requestFilter:""} setValue={setRequestFilter}/>;
      case "logs":return <FilterPreview t={t} kind="logs" value={ownsDrafts?logFilter:""} setValue={setLogFilter}/>;
      default:return <PendingPage t={t}/>;
    }
  };
  return <ConsoleShell {...language} username={username} logout={logout} busy={auth.busy}><Routes>
    {pages.map(page=><Route key={page.id} path={page.path} element={<>
      <PageHeader title={t(page.title)} description={t(page.intro)} eyebrow={t("workspace")}/>
      {content(page)}
    </>}/>)}
    <Route path="*" element={<>
      <PageHeader title={t("notFound")} description={t("notFoundIntro")}/>
      <Link className="button" to="/overview">{t("toOverview")}</Link>
    </>}/>
  </Routes></ConsoleShell>;
}
