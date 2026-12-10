import {useEffect,useRef,useState,type ReactNode} from "react";
import {Activity,ClipboardList,Database,FileText,Menu,Network,Search,Settings,Tags,X} from "lucide-react";
import {NavLink,useLocation} from "react-router-dom";
import {Brand,LanguageSwitch} from "../shared/components.tsx";
import type {Locale,Translate} from "../shared/i18n.ts";
import {navigation,type ConsolePage} from "./navigation.ts";

export const pageIcons={
  overview:Activity,logs:FileText,playground:Search,requests:ClipboardList,
  catalog:Database,transformation:Network,aliases:Tags,configuration:Settings,
};

export function PageIcon({page,size=19}:{page:ConsolePage;size?:number}){
  const Icon=pageIcons[page.id as keyof typeof pageIcons];
  return <Icon size={size} aria-hidden="true"/>;
}

function Navigation({t,onNavigate}:{t:Translate;onNavigate?:()=>void}){
  return <nav className="navigation" aria-label={t("navigation")}>
    {navigation.map(({group,pages})=><section key={group} className="nav-group" aria-label={t(group)}>
      <h2 className="group-label">{t(group)}</h2>
      <ul>{pages.map(page=><li key={page.id}>
        <NavLink to={page.path} end title={t(page.title)} aria-label={t(page.title)} onClick={onNavigate}>
          <PageIcon page={page}/><span className="nav-label">{t(page.title)}</span>
        </NavLink>
      </li>)}</ul>
    </section>)}
  </nav>;
}

export function ConsoleShell({locale,setLocale,t,children,username,logout,busy}:{
  locale:Locale;setLocale:(locale:Locale)=>void;t:Translate;children:ReactNode;
  username:string;logout:()=>Promise<void>;busy:boolean;
}){
  const dialog=useRef<HTMLDialogElement>(null),trigger=useRef<HTMLButtonElement>(null);
  const [menuOpen,setMenuOpen]=useState(false);
  const [logoutError,setLogoutError]=useState(false);
  const {pathname}=useLocation();
  const previous=useRef(pathname),lastClose=useRef<"navigation"|"dismiss">("dismiss");
  useEffect(()=>{
    if(previous.current!==pathname){
      if(dialog.current?.open){lastClose.current="navigation";dialog.current.close();}
      document.getElementById("page-heading")?.focus({preventScroll:true});
      previous.current=pathname;
    }
  },[pathname]);
  useEffect(()=>{
    const desktop=window.matchMedia("(min-width: 1200px)");
    const close=()=>{if(desktop.matches)dialog.current?.close();};
    desktop.addEventListener("change",close);
    return ()=>desktop.removeEventListener("change",close);
  },[]);
  const open=()=>{
    lastClose.current="dismiss";
    dialog.current?.showModal();
    setMenuOpen(true);
  };
  const onClose=()=>{
    setMenuOpen(false);
    if(lastClose.current==="dismiss")trigger.current?.focus();
  };
  const signOut=async()=>{
    setLogoutError(false);
    dialog.current?.close();
    try{await logout();}catch{setLogoutError(true);}
  };
  return <div className="shell">
    <a className="skip-link" href="#main-content">{t("skip")}</a>
    <aside className="sidebar">
      <Brand/>
      <Navigation t={t}/>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <div className="toolbar-start">
          <button type="button" className="icon-button menu-trigger" ref={trigger} onClick={open}
            aria-haspopup="dialog" aria-expanded={menuOpen} aria-controls="navigation-drawer" aria-label={t("openNavigation")}>
            <Menu size={21} aria-hidden="true"/>
          </button>
          <span className="environment"><span aria-hidden="true"/>{t("preview")}</span>
        </div>
        <div className="toolbar-end">
          <div className="topbar-account">
            <span className="account-name" title={username}>{username}</span>
            <button type="button" className="button" disabled={busy} onClick={()=>void signOut()}>
              {t(busy?"signingOut":"logout")}
            </button>
          </div>
          <LanguageSwitch locale={locale} setLocale={setLocale} t={t}/>
        </div>
      </header>
      <main className="content" id="main-content" tabIndex={-1}>
        {logoutError && <p className="auth-error" role="alert">{t("logoutFailed")}</p>}
        {children}
      </main>
    </div>
    <dialog className="nav-drawer" id="navigation-drawer" ref={dialog} aria-label={t("navigation")} onClose={onClose}>
      <div className="drawer-header">
        <Brand/>
        <button type="button" className="icon-button" aria-label={t("closeNavigation")} onClick={()=>dialog.current?.close()}>
          <X size={21} aria-hidden="true"/>
        </button>
      </div>
      <Navigation t={t} onNavigate={()=>{
        lastClose.current="navigation";
        dialog.current?.close();
        document.getElementById("page-heading")?.focus({preventScroll:true});
      }}/>
      <div className="drawer-account">
        <span className="account-name" title={username}>{username}</span>
        <button type="button" className="button" disabled={busy} onClick={()=>void signOut()}>
          {t(busy?"signingOut":"logout")}
        </button>
      </div>
    </dialog>
  </div>;
}
