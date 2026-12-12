import {constants} from "node:fs";
import {open} from "node:fs/promises";
import {findPackageJSON} from "node:module";
import {dirname,join} from "node:path";
import {Readable} from "node:stream";
import type {FastifyPluginAsync,FastifyReply,FastifyRequest} from "fastify";
import {routeNotFound} from "../../../shared/src/http/not-found.js";

const packageJson=findPackageJSON(import.meta.url);
if(!packageJson)throw new Error("Search-System package.json not found");
export const consoleWebBuildPath=join(dirname(packageJson),"frontend","dist");
const assetTypes={
  js:"text/javascript; charset=utf-8",css:"text/css; charset=utf-8",svg:"image/svg+xml",
  png:"image/png",webp:"image/webp",woff2:"font/woff2",
} as const;
const publicAsset=/^[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,}\.(js|css|svg|png|webp|woff2)$/;
const pagePath=/^[a-z0-9-]+(?:\/[a-z0-9-]+)*\/?$/;
const pagePolicy="default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; "+
  "object-src 'none'; style-src 'self' 'unsafe-inline'";

function wantsPage(request:FastifyRequest) {
  const accept=request.headers.accept;
  if(!accept)return false;
  return accept.split(",").some(type=>{
    const [media,...parameters]=type.toLowerCase().split(";").map(part=>part.trim());
    const quality=parameters.find(part=>part.startsWith("q="));
    return media==="text/html" && (quality===undefined || Number(quality.slice(2))>0);
  });
}

/** Files come from the release's Vite build; names in requests never select arbitrary files. */
export const consoleWebPlugin:FastifyPluginAsync<{directory:string}>=async(app,{directory})=>{
  app.addHook("onRequest",async(_request,reply)=>{
    reply.header("x-content-type-options","nosniff").header("cache-control","no-store");
  });

  async function readPage() {
    const file=await open(join(directory,"index.html"),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const info=await file.stat();
      if(!info.isFile() || info.size>256*1024)throw new Error("Invalid Console index");
      return await file.readFile();
    } finally {await file.close();}
  }

  app.get("/",{exposeHeadRoute:true},async(request,reply)=>{
    const url=request.raw.url??"";
    const query=url.indexOf("?");
    const path=query===-1?url:url.slice(0,query);
    if(path==="/console")return reply.redirect(`/console/${query===-1?"":url.slice(query)}`,308);
    return sendPage(request,reply);
  });

  async function sendPage(request:FastifyRequest,reply:FastifyReply) {
    try {
      const html=await readPage();
      return reply.type("text/html; charset=utf-8").header("content-security-policy",pagePolicy)
        .header("referrer-policy","no-referrer").send(html);
    } catch {
      return reply.code(503).send({version:"1",request_id:request.id,status:"console_unavailable"});
    }
  }

  app.get<{Params:{file:string}}>("/assets/:file",{exposeHeadRoute:true},async(request,reply)=>{
    const file=request.params.file,match=publicAsset.exec(file);
    if(!match)return routeNotFound(request,reply);
    const type=assetTypes[match[1] as keyof typeof assetTypes];
    try {
      const asset=await open(join(directory,"assets",file),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      let streaming=false;
      try {
        const info=await asset.stat();
        if(!info.isFile())return routeNotFound(request,reply);
        reply.type(type).header("content-length",info.size).header("cache-control","public, max-age=31536000, immutable");
        // Fastify's automatic HEAD handler preserves the declared size for streams.
        if(request.method==="HEAD")return reply.send(Readable.from([]));
        const stream=asset.createReadStream();
        streaming=true;
        // The stream now owns the file descriptor, including when the client disconnects.
        try {return reply.send(stream);}
        catch(error){stream.destroy();throw error;}
      } finally {
        if(!streaming)await asset.close();
      }
    } catch {
      reply.removeHeader("content-length").header("cache-control","no-store").type("application/json");
      return routeNotFound(request,reply);
    }
  });

  app.get<{Params:{"*":string}}>("/*",{exposeHeadRoute:true},async(request,reply)=>{
    const path=request.params["*"];
    if(path==="assets" || path.startsWith("assets/") || !pagePath.test(path) || !wantsPage(request))
      return routeNotFound(request,reply);
    return sendPage(request,reply);
  });
};
