export interface ConsoleSession {
  admin:{id:string;username:string};
  expires_at:string;
  csrf_token:string;
}

export interface ConsoleCredentials {username:string;password:string}
export type AuthErrorKind="unauthorized"|"invalid_credentials"|"forbidden"|"rate_limited"|"unavailable";
export class ConsoleAuthError extends Error {
  readonly kind:AuthErrorKind;
  readonly retryAfter?:number;
  constructor(kind:AuthErrorKind,retryAfter?:number){
    super(kind);
    this.kind=kind;
    this.retryAfter=retryAfter;
  }
}

export const consoleApiPrefix="/admin/api/v1";
const validSecret=/^[A-Za-z0-9_-]{43}$/;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function record(value:unknown):value is Record<string,unknown> {
  return typeof value==="object" && value!==null && !Array.isArray(value);
}

function readSession(value:Record<string,unknown>):ConsoleSession {
  const {admin,expires_at,csrf_token}=value;
  if(!record(admin) || typeof admin.id!=="string" || !uuid.test(admin.id) ||
    typeof admin.username!=="string" || !/^[a-z0-9][a-z0-9_.-]{2,63}$/.test(admin.username) ||
    typeof expires_at!=="string" || !Number.isFinite(Date.parse(expires_at)) ||
    typeof csrf_token!=="string" || csrf_token.length!==43 || !validSecret.test(csrf_token))
    throw new ConsoleAuthError("unavailable");
  return {admin:{id:admin.id,username:admin.username},expires_at,csrf_token};
}

export function createConsoleAuthApi(fetcher:typeof fetch=fetch) {
  async function request(path:"session"|"login"|"logout",signal:AbortSignal,options:RequestInit={}) {
    const headers=new Headers(options.headers);
    headers.set("accept","application/json");
    let response:Response;
    let value:unknown;
    try {
      response=await fetcher(`${consoleApiPrefix}/${path}`,{...options,headers,credentials:"same-origin",cache:"no-store",
        redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(10_000)])});
      if(!/^application\/json(?:;|$)/i.test(response.headers.get("content-type")??""))throw new Error("Unexpected content type");
      value=await response.json();
    } catch {
      signal.throwIfAborted();
      throw new ConsoleAuthError("unavailable");
    }
    if(!record(value) || value.version!=="1" || typeof value.request_id!=="string")
      throw new ConsoleAuthError("unavailable");
    if(response.status===200 && value.status==="ok")return value;
    if(response.status===401 && value.status==="invalid_credentials")throw new ConsoleAuthError("invalid_credentials");
    if(response.status===401 && value.status==="unauthorized")throw new ConsoleAuthError("unauthorized");
    if(response.status===403 && value.status==="forbidden")throw new ConsoleAuthError("forbidden");
    if(response.status===429 && value.status==="rate_limited"){
      const retry=Number(response.headers.get("retry-after"));
      throw new ConsoleAuthError("rate_limited",Number.isInteger(retry) && retry>0 && retry<=60?retry:undefined);
    }
    throw new ConsoleAuthError("unavailable");
  }
  return {
    async session(signal:AbortSignal){return readSession(await request("session",signal));},
    async login(credentials:ConsoleCredentials,signal:AbortSignal){
      return readSession(await request("login",signal,{
        method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(credentials),
      }));
    },
    async logout(csrfToken:string,signal:AbortSignal){
      await request("logout",signal,{method:"POST",headers:{"x-csrf-token":csrfToken}});
    },
  };
}
