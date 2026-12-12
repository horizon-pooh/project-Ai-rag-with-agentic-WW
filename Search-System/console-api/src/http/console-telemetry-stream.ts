import {once} from "node:events";
import type {ServerResponse} from "node:http";
import type {Writable} from "node:stream";
import {setTimeout as delay} from "node:timers/promises";
import type {FastifyInstance,FastifyReply} from "fastify";
import type {ConsoleSession} from "../repositories/console-auth.repository.js";
import type {TelemetryStream} from "../../../shared/src/runtime/telemetry-stream.js";

const MAX_STREAMS=16;
const HEARTBEAT_MS=10_000;
const POLL_MS=250;

export async function writeStreamFrame(response:ServerResponse|Writable,
  frame:string,signal:AbortSignal,drainTimeoutMs=2_000) {
  signal.throwIfAborted();
  if(!response.write(frame))
    await once(response,"drain",{signal:AbortSignal.any([signal,AbortSignal.timeout(drainTimeoutMs)])});
}

export function createConsoleStreamTransport(app:FastifyInstance,stream:TelemetryStream) {
  const connections=new Set<ServerResponse>();
  let closing=false;
  app.addHook("preClose",async()=>{
    closing=true;
    for(const response of connections)response.destroy();
  });

  return {
    accepting:()=>!closing && connections.size<MAX_STREAMS,
    async send(reply:FastifyReply,session:ConsoleSession,recheck:()=>Promise<ConsoleSession|null>,resume?:string) {
      const response=reply.raw;
      if(response.destroyed)return;
      const disconnected=new AbortController(),{signal}=disconnected;
      const stop=()=>disconnected.abort();
      response.once("close",stop);
      connections.add(response);
      reply.hijack();
      const write=(frame:string)=>writeStreamFrame(response,frame,signal);
      const emit=(event:string,id:string,data:object)=>write(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      let expiresAt=Date.parse(session.expiresAt);
      let nextHeartbeat=performance.now()+HEARTBEAT_MS;
      try {
        for(const [name,value] of Object.entries(reply.getHeaders()))
          if(value!==undefined)response.setHeader(name,value);
        response.writeHead(200,{"content-type":"text/event-stream; charset=utf-8",
          "cache-control":"no-store, no-transform","x-accel-buffering":"no"});
        await write("retry: 2000\n\n");
        let cursor=resume;
        while(!signal.aborted && Date.now()<expiresAt) {
          if(performance.now()>=nextHeartbeat) {
            const current=await recheck();
            if(!current || Date.now()>=expiresAt)break;
            expiresAt=Date.parse(current.expiresAt);
            nextHeartbeat=performance.now()+HEARTBEAT_MS;
            await write(": heartbeat\n\n");
          }
          const {head,gap,events}=stream.poll(cursor);
          if(gap || cursor===undefined) {
            await emit(gap?"gap":"ready",head,gap?{version:"1",action:"reload_logs"}:{version:"1"});
            cursor=head;
          }
          for(const {id,event} of events) {
            if(Date.now()>=expiresAt || performance.now()>=nextHeartbeat)break;
            await emit("request",id,{version:"1",item:event});
            cursor=id;
          }
          await delay(POLL_MS,undefined,{signal});
        }
        if(!signal.aborted)response.end();
      } catch {
        // Prevent a stalled socket or failed session check from retaining a subscriber.
        response.destroy();
      } finally {
        connections.delete(response);
        response.removeListener("close",stop);
      }
    },
  };
}
