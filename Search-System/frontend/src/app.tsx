import {useEffect,useState} from "react";
import {Braces,Search} from "lucide-react";
import {Link,Navigate,Route,Routes,useLocation} from "react-router-dom";
import {PageHeader,Panel,ResourceState,useResource} from "./components.tsx";
import {ConsoleShell} from "./console-shell.tsx";
import {isLocale,translate,type Locale,type Translate} from "./i18n.ts";
import {pages,type ConsolePage} from "./navigation.ts";
import {AuthScreen,Login} from "./login.tsx";
import {useConsoleSession} from "./use-console-session.ts";
import {consoleReturnPath} from "./return-path.ts";
import {Overview} from "./overview.tsx";
import {SystemLogs} from "./system-logs.tsx";

const localeKey="search-console.locale";
const sample='{\n  "query": "ทีวี",\n  "limit": 5\n}';

function initialLocale():Locale {
  try {
    const stored=localStorage.getItem(localeKey);
    if(isLocale(stored))return stored;
  } catch { /* Storage may be blocked in preview environments. */ }
  return "en";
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

function FilterPreview({value,setValue,t}:{value:string;setValue:(value:string)=>void;t:Translate}){
  const state=useResource();
  return <Panel title={t("requestFilter")}>
    <label htmlFor="requests-filter" className="field-label">{t("filterValue")}</label>
    <div className="filters">
      <div className="search-field">
        <Search size={17} aria-hidden="true"/>
        <input id="requests-filter" value={value} onChange={e=>setValue(e.currentTarget.value)}
          maxLength={120} aria-describedby="requests-hint"/>
      </div>
      <button type="button" className="button" onClick={()=>setValue("")} disabled={!value}>{t("clearFilter")}</button>
    </div>
    <p className="panel-caption" id="requests-hint">{t("filterHint")}</p>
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
      setDraft("");setRequestFilter("");setDraftOwner(admin.id);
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
      setDraft("");setRequestFilter("");setDraftOwner(null);
    }
  };
  const content=(page:ConsolePage)=>{
    switch(page.id){
      case "overview":return <Overview key={id} t={t} locale={locale} recheck={auth.recheck}/>;
      case "playground":return <Playground t={t} draft={ownsDrafts?draft:""} setDraft={setDraft}/>;
      case "requests":return <FilterPreview t={t} value={ownsDrafts?requestFilter:""} setValue={setRequestFilter}/>;
      case "logs":return <SystemLogs key={id} t={t} locale={locale} recheck={auth.recheck}/>;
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
