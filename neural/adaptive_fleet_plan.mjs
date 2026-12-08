// Adapter to the original owner planner, never an allocator/dispatcher.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
export const PLANNER_SHA="5133b37878a9cb82af0374e95d208ceea222894832e31ab4a8900ea333d02069";
const hash=x=>createHash("sha256").update(x).digest("hex");
const need=(ok,msg)=>{if(!ok)throw Error(msg)};
const id=x=>typeof x==="string"&&/^[A-Za-z0-9_.:-]{1,120}$/.test(x);
const digest=x=>typeof x==="string"&&/^[0-9a-f]{64}$/.test(x);
const validMs=x=>typeof x==="number"&&Number.isFinite(x)&&x>0&&x<=1e6;
const median=s=>{let a=[...s].sort((a,b)=>a-b);return(a[3]+a[4])/2};
export function buildInput(ownerRaw, measurementRaws, asOf){
  const a=JSON.parse(ownerRaw),t=Date.parse(asOf);
  need(a.schema==="warpfield.manual-fleet-advisory/v1"&&a.dispatchAuthorized===false&&a.optimizerUpdateAuthorized===false,"advisory_only");
  need(Number.isFinite(t)&&typeof a.sourceSha==="string"&&/^[0-9a-f]{40}$/.test(a.sourceSha)&&digest(a.weightsSha256)&&digest(a.datasetSha256),"round_binding");
  need(a.quantum===128&&a.count===768&&a.seed===20261281&&a.step===0&&id(a.work),"bounded_scope");
  need(Array.isArray(a.slots)&&a.slots.length>0&&a.slots.length<=6&&Array.isArray(measurementRaws),"slots");
  const profiles=new Map();
  for(const raw of measurementRaws){
    const p=JSON.parse(raw);
    need(p.schema==="warpfield.pipeline-profile/v1"&&id(p.worker)&&!profiles.has(p.worker),"duplicate_or_invalid_profile");
    need(p.sourceSha===a.sourceSha&&p.weightsSha256===a.weightsSha256&&p.datasetSha256===a.datasetSha256&&p.seed===a.seed&&p.total===a.count&&p.quantum===a.quantum,"measurement_binding");
    const at=Date.parse(p.observedAt);
    need(Number.isFinite(at)&&at<=t&&t-at<=120000,"stale_measurement");
    need(Array.isArray(p.rows)&&p.rows.length>=1&&p.rows.length<=5&&new Set(p.rows.map(r=>r.route)).size===p.rows.length,"invalid_route_rows");
    for(const r of p.rows){
      need((r.route==="numpy"&&r.depth===0)||([1,2,4,8].includes(r.depth)&&r.route==="resident-"+r.depth),"route");
      need(Array.isArray(r.samplesMs)&&r.samplesMs.length===8&&r.samplesMs.every(validMs)&&r.p95Ms===Math.max(...r.samplesMs)&&Math.abs(r.medianMs-median(r.samplesMs))<1e-8,"timing");
      need(Number.isFinite(r.relativeL2)&&r.relativeL2>=0&&Number.isFinite(r.relativeLoss)&&r.relativeLoss>=0&&r.eligible===(r.relativeL2<.001&&r.relativeLoss<.001),"parity");
    }
    const cpu=p.rows.find(r=>r.route==="numpy"),serial=p.rows.find(r=>r.depth===1);
    need(cpu?.eligible,"cpu_oracle_missing");
    const pool=p.rows.filter(r=>r.eligible&&(r.depth<=1||(serial&&r.medianMs<serial.medianMs&&r.p95Ms<serial.p95Ms))&&(r.route==="numpy"||(r.medianMs<cpu.medianMs&&r.p95Ms<cpu.p95Ms)));
    pool.sort((x,y)=>x.p95Ms-y.p95Ms||x.medianMs-y.medianMs||x.route.localeCompare(y.route));
    need(pool[0]?.route===p.chosen&&Array.isArray(p.quantumMs)&&p.quantumMs.length===6&&p.quantumMs.every(validMs),"selected_route");
    profiles.set(p.worker,{p,sha:hash(raw)});
  }
  const slots=new Set(),handoffs=[],bound=[],availableResources={},routes={};
  for(const s of a.slots){
    need(id(s.worker)&&!slots.has(s.worker)&&digest(s.observationSha256),"invalid_slot");slots.add(s.worker);
    const m=profiles.get(s.worker);
    if(!m)continue;
    const {p,sha}=m;
    need(Number.isSafeInteger(s.maxQuanta)&&s.maxQuanta>=1&&s.maxQuanta<=6&&s.manualScopeApproved===true,"bounded_manual_scope");
    need(s.measurementSha256===sha&&s.sourceSha===a.sourceSha,"slot_binding");
    const observed=Date.parse(s.observedAt);
    need(Number.isFinite(observed)&&observed<=t&&t-observed<=120000,"stale_observation");
    need(s.power==="AC"||s.power==="battery","power_unknown");
    if(p.chosen!=="numpy"&&s.power!=="AC")continue;
    if(s.healthClear!==true||s.transportVerified!==true)continue;
    const stageId="gradient-"+s.worker,resources={[s.worker+":slot"]:1};
    availableResources[s.worker+":slot"]=1;
    handoffs.push({stageId,executor:s.worker,work:a.work,sourceSha:a.sourceSha,observationSha256:s.observationSha256,adapterRef:"warpfield/neural/fleet_worker.py",adapterRevision:a.sourceSha,requiresOwnerAdmission:true,dispatchAuthorized:false,resources});
    bound.push({worker:s.worker,executor:s.worker,stageId,stageWork:a.work,sourceSha:a.sourceSha,observationSha256:s.observationSha256,adapterRevision:a.sourceSha,roundWork:a.work,datasetSha256:a.datasetSha256,weightsSha256:a.weightsSha256,step:0,quantum:128,observedAt:p.observedAt,measurementSha256:sha,gradientEquivalent:true,workloadAllowed:true,runtimeVerified:true,hostHealthClear:true,transportVerified:true,rangeFlexibleVerified:true,checkpointCompatible:true,quantumMs:p.quantumMs.map(x=>Math.max(1,Math.ceil(x))),maxQuanta:s.maxQuanta,setupMs:0,transferMs:0});
    routes[s.worker]={backend:p.chosen==="numpy"?"numpy":"mlx-gpu-resident",residentDepth:p.chosen==="numpy"?1:Number(p.chosen.split("-")[1]),residentBatch:128,noGpu:p.chosen==="numpy"};
  }
  need([...profiles.keys()].every(k=>slots.has(k)),"unbound_measurement");
  const input={schema:"nexus.elastic-gradient-round/v1",asOf,work:a.work,sourceSha:a.sourceSha,datasetSha256:a.datasetSha256,weightsSha256:a.weightsSha256,allocationSha256:hash(ownerRaw),step:0,start:0,count:768,quantum:128,dimension:8192,maxRoundMs:1000,maxAgeSeconds:120,previousAttempt:"not_started",availableResources,handoffs,profiles:bound};
  return {input,routes};
}
export function advise(ownerRaw,measurementRaws,asOf,planElasticRound){
  const {input,routes}=buildInput(ownerRaw,measurementRaws,asOf);
  const advice=planElasticRound(input);
  need(advice.dispatchAuthorized===false&&advice.optimizerUpdateAuthorized===false&&advice.providerInvoked===false,"planner_authority");
  return {schema:"warpfield.adaptive-fleet-advice/v1",qualification:"manual scoped advisory only; original Nexus planner; estimates warmed compute only, not end-to-end or lease",input,advice,routes,dispatchAuthorized:false,optimizerUpdateAuthorized:false};
}
async function main(){
  const [planner,owner,out,asOf,...profiles]=process.argv.slice(2);
  need(planner&&owner&&out&&asOf&&profiles.length,"usage: planner owner out asOf profiles...");
  need(hash(readFileSync(planner))===PLANNER_SHA,"planner_digest");
  const {planElasticRound}=await import(pathToFileURL(resolve(planner)).href);
  const r=advise(readFileSync(owner),profiles.map(p=>readFileSync(p)),asOf,planElasticRound);
  writeFileSync(out,JSON.stringify(r,null,2)+"\n",{flag:"wx"});
  console.log(JSON.stringify({status:r.advice.status,assignments:r.advice.assignments,routes:r.routes,dispatchAuthorized:false},null,2));
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)await main();
