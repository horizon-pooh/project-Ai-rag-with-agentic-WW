import {jobIdPattern,jobPageCursor} from "./console-jobs-api.ts";

export const transformationSteps=["readiness","jobs","sync","transform","embeddings"] as const;
export type TransformationStep=typeof transformationSteps[number];
type Location={step:TransformationStep;jobId:string|null;after:string|null;before:string|null};

export function transformationLocation(params:URLSearchParams):Location {
  const id=params.get("jobId");
  const step=params.get("step");
  const jobId=id && jobIdPattern.test(id)?id:null;
  return {
    step:transformationSteps.find(candidate=>candidate===step)??(params.size?"jobs":"readiness"),jobId,
    after:jobPageCursor(params.get("after")),before:jobId?jobPageCursor(params.get("before")):null,
  };
}

export function transformationHref(current:Location,changes:Partial<Location>={}){
  const {step,jobId,after,before}={...current,...changes};
  const params=new URLSearchParams({step});
  if(jobId)params.set("jobId",jobId);
  if(after)params.set("after",after);
  if(jobId && before)params.set("before",before);
  return `/transformation?${params}`;
}
