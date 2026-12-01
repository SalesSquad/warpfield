// Research mission execution through the exact existing Rust/WASM binary.
// No product promotion, network, or external model; typed plan bounds are checked.
import fs from "node:fs";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {Planner,parse,CARD} from "./runtime.mjs";
import {AtomPlanner} from "./atom_runtime.mjs";
const OFF=[260,262,265,268,271,274,276],DURATION=[1,2,4,8];
export function decodeActions(actions,kind,prior){
 if(!Array.isArray(actions)||!actions.every(Number.isSafeInteger))throw Error("integer plan required");
 if(kind==="log"){if(actions.length!==1||actions[0]<280||actions[0]>288)throw Error("log bound");return []}
 const n=kind==="mission"?2:1,base=n===2?1:0;
 if(actions.length!==base+n*7||(n===2&&actions[0]!==291))throw Error("plan arity");
 const legs=[];
 for(let i=0;i<n;i++){
  const vals=actions.slice(base+i*7,base+i*7+7).map((v,j)=>v-OFF[j]);
  if(vals.some((v,j)=>v<0||v>=CARD[j]))throw Error("plan token bound");
  if(vals[0]===1&&JSON.stringify(vals)!==JSON.stringify([1,1,1,...prior.slice(2)]))throw Error("abstention must be neutral");
  legs.push(vals);
 }
 return legs;
}
function run(abi,actions,kind,prior){
 const legs=decodeActions(actions,kind,prior);
 assert.equal(abi.wf_init(),1);
 const start=abi.wf_get(0);let steps=0;
 const trace=[];
 for(const a of legs){
  if(a[0]){trace.push({abstain:true});continue}
  const tick0=Number(abi.wf_get(0));
  for(let i=0;i<DURATION[a[6]]*60;i++){
   // Research mapping: yaw/pitch are relative per-tick controls, mood is presentation.
   if(abi.wf_step((a[1]-1)*512,(a[2]-1)*384,[1024,4096,8192][a[4]],a[5])!==1)throw Error("authority rejected model control");
   steps++;
  }
  trace.push({startTick:tick0,endTick:Number(abi.wf_get(0)),mood:a[3],boost:Boolean(a[5]),digest:BigInt.asUintN(64,abi.wf_get(10)).toString(16).padStart(16,"0")});
 }
 assert.equal(abi.wf_get(0),start+BigInt(steps));
 const pose=Array.from({length:10},(_,i)=>Number(abi.wf_get(i)));
 return {steps,trace,pose,digest:BigInt.asUintN(64,abi.wf_get(10)).toString(16).padStart(16,"0")};
}
const [artifactPath,wasmPath,fixturePath]=process.argv.slice(2);
if(!fixturePath)throw Error("usage: node pilot.mjs own-planner.json warp_core.wasm fixture.json");
const raw=fs.readFileSync(artifactPath),artifact=JSON.parse(raw.toString()),planner=artifact.schema==="warpfield.v5.own-atom-planner.v1"?new AtomPlanner(artifact):new Planner(artifact);
const wasm=fs.readFileSync(wasmPath),{instance}=await WebAssembly.instantiate(wasm,{});
const fixture=JSON.parse(fs.readFileSync(fixturePath,"utf8"));
let exact=0,physical=0,attempted=0,accepted=0,wrongClear=0,maxLogitError=0,totalTicks=0;
const rows=fixture.rows;
for(let i=0;i<rows.length;i++){
 const r=rows[i],p=planner.predict(r.prompt),parsed=parse(r.prompt);
 if(fixture.predictions)assert.deepEqual(p.actions,fixture.predictions[i],"Python/JS prediction mismatch");
 if(fixture.logits&&p.logits)for(let f=0;f<14;f++)for(let j=0;j<4;j++)maxLogitError=Math.max(maxLogitError,Math.abs(p.logits[f][j]-fixture.logits[i][f][j]));
 exact+=Number(JSON.stringify(p.actions)===JSON.stringify(r.actions));
 if(parsed.kind==="log")continue;
 if(r.abstain&&p.actions[0]!==261)wrongClear++;
 attempted++;
 const actual=run(instance.exports,p.actions,parsed.kind,parsed.prior),reference=run(instance.exports,r.actions,parsed.kind,parsed.prior);
 accepted++;totalTicks+=actual.steps;
 physical+=Number(actual.digest===reference.digest);
 if(JSON.stringify(p.actions)===JSON.stringify(r.actions))assert.deepEqual(actual,reference);
}
assert.ok(maxLogitError<.01,"cross-runtime logits mismatch");
console.log(JSON.stringify({schema:"warpfield.v5.wasm-mission-eval.v1",artifactSha256:createHash("sha256").update(raw).digest("hex"),wasmSha256:createHash("sha256").update(wasm).digest("hex"),rows:rows.length,exactPlans:exact,attemptedMissions:attempted,acceptedMissions:accepted,matchingAuthorityDigests:physical,wrongClearOnAbstain:wrongClear,totalActualTicks:totalTicks,maxLogitError,qualification:"Standalone research runtime, no production authority bypass; incorrect valid plans may still move incorrectly, not promoted."},null,2));
