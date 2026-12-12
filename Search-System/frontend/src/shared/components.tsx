import type {ReactNode} from "react";
import {Search} from "lucide-react";
import type {Locale,Translate} from "./i18n.ts";

export function Brand(){
  return <div className="brand">
    <span className="brand-icon"><Search size={20} aria-hidden="true"/></span>
    <span className="brand-copy"><strong>Search-System</strong><small>Dev Console</small></span>
  </div>;
}

export function LanguageSwitch({locale,setLocale,t}:{locale:Locale;setLocale:(locale:Locale)=>void;t:Translate}){
  return <div className="language-switch" role="group" aria-label={t("language")}>
    <button type="button" lang="en" aria-label="English" aria-pressed={locale==="en"} onClick={()=>setLocale("en")}>EN</button>
    <button type="button" lang="th" aria-label="ภาษาไทย" aria-pressed={locale==="th"} onClick={()=>setLocale("th")}>TH</button>
  </div>;
}

export function PageHeader({title,description,eyebrow}:{title:string;description:string;eyebrow?:string}){
  return <header className="page-header">
    {eyebrow && <p className="eyebrow">{eyebrow}</p>}
    <h1 id="page-heading" tabIndex={-1}>{title}</h1>
    <p>{description}</p>
  </header>;
}

export function Panel({title,children}:{title:string;children:ReactNode}){
  return <section className="panel"><h2>{title}</h2>{children}</section>;
}
