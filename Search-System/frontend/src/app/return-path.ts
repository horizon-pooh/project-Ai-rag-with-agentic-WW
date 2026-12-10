import {pages} from "./navigation.ts";

const allowed=new Set(pages.map(page=>page.path));

export function consoleReturnPath(value:unknown):string {
  if(typeof value!=="string" || value.length>2048 || /[\\\u0000-\u0020\u007f]/.test(value))return "/overview";
  const pathname=value.split(/[?#]/,1)[0];
  return pathname && allowed.has(pathname)?value:"/overview";
}
