import type {FastifyReply} from "fastify";
import {createSearchDeadline,type SearchExecution} from "../../../shared/src/runtime/search-deadline.js";
import type {SearchTraceCapture} from "../../../shared/src/runtime/search-trace.js";

/** Execution budget starts after body parsing, auth and Fastify schema validation. */
export async function executeSearchRequest<T>(reply:FastifyReply,milliseconds:number,run:(execution:SearchExecution)=>Promise<T>,
  trace?:SearchTraceCapture) {
  const context=createSearchDeadline(milliseconds,trace);
  const disconnect=()=>{
    if(!reply.raw.writableFinished)context.disconnect();
  };
  reply.raw.once("close",disconnect);
  try {
    if(reply.raw.destroyed)disconnect();
    context.execution.remainingMs();
    const result=await run(context.execution);
    context.execution.remainingMs();
    return result;
  } catch(error) {
    if(reply.raw.destroyed && !reply.raw.writableFinished){
      reply.hijack();
      return;
    }
    context.execution.remainingMs();
    throw error;
  } finally {
    reply.raw.removeListener("close",disconnect);
    context.close();
  }
}
