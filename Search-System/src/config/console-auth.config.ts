export interface ConsoleAuthConfig {
  origin:string;
  secureCookies:boolean;
}

export function readConsoleAuthConfig(env:NodeJS.ProcessEnv):ConsoleAuthConfig {
  const raw=env.CONSOLE_ORIGIN;
  let url:URL;
  try {url=new URL(raw??"");}
  catch {throw new Error("CONSOLE_ORIGIN must be a single browser origin");}
  if(url.origin!==raw)throw new Error("CONSOLE_ORIGIN must be a single browser origin");
  const secureCookies=url.protocol==="https:";
  if(!secureCookies && !(url.protocol==="http:" && env.NODE_ENV!=="production" &&
    ["localhost","127.0.0.1","[::1]"].includes(url.hostname) &&
    ["localhost","127.0.0.1","::1"].includes(env.HOST??"127.0.0.1")))
    throw new Error("Console requires HTTPS except on development loopback");
  return {origin:url.origin,secureCookies};
}
