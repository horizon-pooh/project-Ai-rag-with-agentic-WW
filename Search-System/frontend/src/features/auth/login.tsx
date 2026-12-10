import {useRef,useState,type FormEvent} from "react";
import {LockKeyhole} from "lucide-react";
import {Brand,LanguageSwitch,PageHeader} from "../../shared/components.tsx";
import {ConsoleAuthError,type ConsoleCredentials} from "./console-auth-api.ts";
import type {Locale,MessageKey,Translate} from "../../shared/i18n.ts";

export interface LanguageProps {locale:Locale;setLocale:(locale:Locale)=>void;t:Translate}

export function AuthScreen({locale,setLocale,t,status,retry,children}:LanguageProps & {
  status:"login"|"checking"|"unavailable";retry?:()=>void;children?:React.ReactNode;
}){
  return <main className="login-screen">
    <div className="login-toolbar"><Brand/><LanguageSwitch locale={locale} setLocale={setLocale} t={t}/></div>
    <section className="login-card">
      <div className="login-mark"><LockKeyhole size={23} aria-hidden="true"/></div>
      <PageHeader title={t("login")} description={t("loginIntro")}/>
      {status==="checking" && <p role="status">{t("checkSession")}</p>}
      {status==="unavailable" && <>
        <p role="alert">{t("authUnavailable")}</p>
        <button type="button" className="button" onClick={retry}>{t("retry")}</button>
      </>}
      {children}
    </section>
  </main>;
}

export function Login({locale,setLocale,t,expired,busy,authenticate}:LanguageProps & {
  expired:boolean;busy:boolean;authenticate:(credentials:ConsoleCredentials)=>Promise<boolean>;
}){
  const [problem,setProblem]=useState<{key:MessageKey;retryAfter?:number}|null>(null);
  const password=useRef<HTMLInputElement>(null);
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(busy)return;
    const data=new FormData(event.currentTarget);
    const credentials={username:String(data.get("username")??""),password:String(data.get("password")??"")};
    setProblem(null);
    try {await authenticate(credentials);}
    catch(error){
      const auth=error instanceof ConsoleAuthError?error:null;
      const key=auth?.kind==="invalid_credentials"?"invalidCredentials":auth?.kind==="forbidden"?"authForbidden":
        auth?.kind==="rate_limited"?"rateLimited":"authUnavailable";
      setProblem({key,retryAfter:auth?.retryAfter});
      if(password.current)password.current.value="";
    }
  }
  return <AuthScreen locale={locale} setLocale={setLocale} t={t} status="login">
    {expired && <p className="login-notice" role="status">{t("sessionExpired")}</p>}
    <form className="login-form" onSubmit={submit} aria-busy={busy}>
      {problem && <p id="login-problem" className="auth-error" role="alert">
        {t(problem.key)}{problem.retryAfter!==undefined && ` (${problem.retryAfter} s)`}
      </p>}
      <label htmlFor="username">{t("username")}</label>
      <input id="username" name="username" autoComplete="username" required minLength={3} maxLength={64}
        pattern="[a-z0-9][a-z0-9_.\\-]{2,63}" autoCapitalize="none" spellCheck={false} readOnly={busy}
        aria-describedby={problem?"login-problem":undefined}/>
      <label htmlFor="password">{t("password")}</label>
      <input id="password" name="password" type="password" autoComplete="current-password" required maxLength={128}
        readOnly={busy} ref={password} aria-describedby={problem?"login-problem":undefined}/>
      <button type="submit" className="button primary" disabled={busy}>{t(busy?"signingIn":"login")}</button>
    </form>
  </AuthScreen>;
}
