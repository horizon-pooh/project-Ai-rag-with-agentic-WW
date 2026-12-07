import {createHash,randomBytes,scrypt,timingSafeEqual} from "node:crypto";

export const ADMIN_USERNAME=/^[a-z0-9][a-z0-9_.-]{2,63}$/;
export const ADMIN_SECRET=/^[A-Za-z0-9_-]{43}$/;
const settings={N:32768,r:8,p:3,maxmem:64*1024*1024};
const derive=(password:string,salt:Buffer)=>new Promise<Buffer>((resolve,reject)=>{
  scrypt(password,salt,32,settings,(error,hash)=>error?reject(error):resolve(hash));
});
const sha256=(text:string)=>createHash("sha256").update(text);

export async function hashAdminPassword(password:string):Promise<string> {
  const length=[...password].length;
  if(length<16 || length>128 || Buffer.byteLength(password)>512 || /[\r\n\0]/.test(password))
    throw new Error("Invalid initial administrator password");
  const salt=randomBytes(16);
  return `scrypt-v1:${salt.toString("hex")}:${(await derive(password,salt)).toString("hex")}`;
}

export async function verifyAdminPassword(password:string,record:string|undefined):Promise<boolean> {
  if(!password || Buffer.byteLength(password)>512)return false;
  const match=record && /^scrypt-v1:([0-9a-f]{32}):([0-9a-f]{64})$/.exec(record);
  // Unknown/disabled accounts do comparable work; never check an empty hash early.
  const actual=await derive(password,match?Buffer.from(match[1]!,"hex"):Buffer.alloc(16));
  const same=timingSafeEqual(actual,match?Buffer.from(match[2]!,"hex"):Buffer.alloc(32));
  return Boolean(match && same);
}

export const newSessionToken=()=>randomBytes(32).toString("base64url");
export const sessionHash=(token:string)=>sha256(token).digest("hex");
export const csrfToken=(session:string)=>sha256("search-console-csrf-v1:"+session).digest("base64url");

export function validCsrf(value:unknown,session:string):boolean {
  return typeof value==="string" && value.length===43 && ADMIN_SECRET.test(value) &&
    timingSafeEqual(Buffer.from(value),Buffer.from(csrfToken(session)));
}
