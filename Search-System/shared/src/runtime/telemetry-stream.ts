import {randomUUID} from "node:crypto";
import type {SearchTelemetryEvent} from "./search-telemetry.js";

export const STREAM_CURSOR_PATTERN=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:(?:0|[1-9][0-9]{0,15})$/;
export const STREAM_REPLAY_LIMIT=200;

/** The boot ID prevents a cursor from a previous process matching a reused sequence. */
export function createTelemetryStream(capacity=STREAM_REPLAY_LIMIT) {
  const bootId=randomUUID();
  const buffer=new Map<number,Omit<SearchTelemetryEvent,"trace">>();
  let latest=0;
  const cursor=(sequence:number)=>`${bootId}:${sequence}`;

  return {
    publish(batch:readonly SearchTelemetryEvent[]) {
      for(const {trace:_trace,...event} of batch) {
        buffer.set(++latest,event);
        buffer.delete(latest-capacity);
      }
    },
    poll(after?:string) {
      const head=cursor(latest);
      if(after===undefined)return {head,gap:false,events:[]};
      const [boot,raw]=after.split(":");
      const sequence=Number(raw);
      if(boot!==bootId || !Number.isSafeInteger(sequence) || sequence<Math.max(0,latest-capacity) || sequence>latest)
        return {head,gap:true,events:[]};
      const events=[];
      for(let i=sequence+1;i<=latest;i++)events.push({id:cursor(i),event:buffer.get(i)!});
      return {head,gap:false,events};
    },
  };
}
export type TelemetryStream=ReturnType<typeof createTelemetryStream>;
