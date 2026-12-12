import {isIP} from "node:net";

export interface ConsoleAuthConfig {
  origin:string;
  secureCookies:boolean;
}

export function isTailscaleIPv4(host:string):boolean {
  if(isIP(host)!==4)return false;
  const [first,second]=host.split(".").map(Number);
  return first===100 && second!>=64 && second!<=127;
}

export function readConsoleAuthConfig(env:NodeJS.ProcessEnv):ConsoleAuthConfig {
  const raw=env.CONSOLE_ORIGIN;
  let url:URL;
  try {url=new URL(raw??"");}
  catch {throw new Error("CONSOLE_ORIGIN must be a single browser origin");}
  if(url.origin!==raw)throw new Error("CONSOLE_ORIGIN must be a single browser origin");
  const secureCookies=url.protocol==="https:";
  const loopback=["localhost","127.0.0.1","[::1]"].includes(url.hostname) &&
    ["localhost","127.0.0.1","::1"].includes(env.HOST??"127.0.0.1");
  const localProxy=env.CONSOLE_LOCAL_PROXY_ENABLED==="true" && env.HOST==="127.0.0.1" && env.PORT==="3191" && url.port==="3190";
  const tailscale=env.CONSOLE_TAILSCALE_HTTP_ENABLED==="true" && isTailscaleIPv4(url.hostname) &&
    (env.HOST===url.hostname || localProxy);
  if(!secureCookies && !(url.protocol==="http:" && env.NODE_ENV!=="production" && (loopback || tailscale)))
    throw new Error("Console requires HTTPS except on development loopback or an explicitly enabled Tailscale IPv4 binding");
  return {origin:url.origin,secureCookies};
}
