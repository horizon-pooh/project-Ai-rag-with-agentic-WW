import {createHmac,randomBytes,timingSafeEqual} from "node:crypto";

export const previewLifetimeMs=10*60_000;
export const previewTokenSchema={type:"string",maxLength:25_000,pattern:"^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]{43}$"};

export function createConsolePreviewToken<T extends {expiresAt:number}>() {
  const key=randomBytes(32);
  const sign=(session:string,body:string)=>createHmac("sha256",key).update(session).update(".").update(body).digest("base64url");
  return {
    seal(session:string,preview:T) {
      const body=Buffer.from(JSON.stringify(preview)).toString("base64url");
      return `${body}.${sign(session,body)}`;
    },
    open(session:string,token:string) {
      const [body,signature]=token.split(".");
      if(!body || signature?.length!==43 || !timingSafeEqual(Buffer.from(signature),Buffer.from(sign(session,body))))return null;
      const preview=JSON.parse(Buffer.from(body,"base64url").toString("utf8")) as T;
      return preview.expiresAt>Date.now()?preview:null;
    },
  };
}
