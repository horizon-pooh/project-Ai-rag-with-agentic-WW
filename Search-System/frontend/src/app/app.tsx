import {useEffect,useState} from "react";
import {Link,Navigate,Route,Routes,useLocation} from "react-router-dom";
import {PageHeader} from "../shared/components.tsx";
import {ConsoleShell} from "./console-shell.tsx";
import {isLocale,translate,type Locale,type Translate} from "../shared/i18n.ts";
import {pages,type ConsolePage} from "./navigation.ts";
import {AuthScreen,Login} from "../features/auth/login.tsx";
import {useConsoleSession} from "../features/auth/use-console-session.ts";
import {consoleReturnPath} from "./return-path.ts";
import {Overview} from "../features/monitoring/overview.tsx";
import {SystemLogs} from "../features/monitoring/system-logs.tsx";
import {Playground} from "../features/search/playground.tsx";
import {Requests} from "../features/search/requests.tsx";
import {Catalog} from "../features/catalog/catalog.tsx";
import {Transformation} from "../features/transformation/transformation.tsx";
import {Aliases} from "../features/aliases/aliases.tsx";
import {Configuration} from "../features/configuration/configuration.tsx";
import {draftFromHistory,type SubmittedDraft} from "../features/search/console-playground-api.ts";

const localeKey="search-console.locale";

function initialLocale():Locale {
  try {
    const stored=localStorage.getItem(localeKey);
    if(isLocale(stored))return stored;
  } catch { /* Storage may be blocked in preview environments. */ }
  return "en";
}

export function App(){
  const [locale,setLocale]=useState<Locale>(initialLocale);
  const [draft,setDraft]=useState("");
  const [lastSubmission,setLastSubmission]=useState<SubmittedDraft|null>(null);
  const [historyDraft,setHistoryDraft]=useState<{requestId:string;restored:boolean}|null>(null);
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
      setDraft("");setLastSubmission(null);setHistoryDraft(null);setDraftOwner(admin.id);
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

  const {admin:{id,username},csrf_token}=auth.state.session;
  const ownsDrafts=draftOwner===id;
  const logout=async()=>{
    if(await auth.logout()){
      setDraft("");setLastSubmission(null);setHistoryDraft(null);setDraftOwner(null);
    }
  };
  function openDraft(requestId:string) {
    if(!ownsDrafts)return false;
    const next=draftFromHistory(requestId,lastSubmission);
    if(draft.trim() && draft!==next.draft && !window.confirm(t("confirmReplaceDraft")))return false;
    setDraft(next.draft);
    setHistoryDraft({requestId,restored:next.restored});
    return true;
  }
  const content=(page:ConsolePage)=>{
    switch(page.id){
      case "overview":return <Overview key={id} t={t} locale={locale} recheck={auth.recheck}/>;
      case "playground":return <Playground key={id} t={t} draft={ownsDrafts?draft:""}
        setDraft={value=>{setDraft(value);setHistoryDraft(null);}} remember={setLastSubmission} history={ownsDrafts?historyDraft:null}
        csrf={csrf_token} recheck={auth.recheck} authBusy={auth.busy || !ownsDrafts}/>;
      case "requests":return <Requests key={id} t={t} locale={locale} recheck={auth.recheck} openDraft={openDraft}/>;
      case "catalog":return <Catalog key={id} t={t} locale={locale} recheck={auth.recheck}/>;
      case "transformation":return <Transformation key={id} t={t} locale={locale} csrf={csrf_token} recheck={auth.recheck} authBusy={auth.busy}/>;
      case "aliases":return <Aliases key={id} t={t} locale={locale} csrf={csrf_token} recheck={auth.recheck} authBusy={auth.busy}/>;
      case "configuration":return <Configuration key={id} t={t} locale={locale} csrf={csrf_token} recheck={auth.recheck} authBusy={auth.busy}/>;
      case "logs":return <SystemLogs key={id} t={t} locale={locale} recheck={auth.recheck}/>;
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
