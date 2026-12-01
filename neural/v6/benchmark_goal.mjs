import fs from "node:fs";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {GoalSelector,goalFeatures} from "../v5/goal_runtime.mjs";
const [wasmPath,selectorPath,seedRaw="20261251",countRaw="1024"]=process.argv.slice(2);
const bytes=fs.readFileSync(wasmPath);
const {instance}=await WebAssembly.instantiate(bytes,{});
const a=instance.exports,selector=new GoalSelector(JSON.parse(fs.readFileSync(selectorPath,"utf8")));
const seed=Number(seedRaw),count=Number(countRaw),TAU=2*Math.PI;
assert.ok(Number.isInteger(count)&&count>0&&count<=4096);
const get=n=>Number(a.wf_get(n)),pose=()=>Array.from({length:10},(_,i)=>get(i)),digest=()=>a.wf_get(10);
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v)),angle=x=>((x+500000)%1000000+1000000)%1000000-500000;
function rng(seed){let s=(seed>>>0)||1;return ()=>{s^=s<<13;s^=s>>>17;s^=s<<5;return (s>>>0)/4294967296}}
function scenario(index){
 const random=rng(seed^Math.imul(index+1,0x85ebca6b));
 assert.equal(a.wf_init(),1);
 const h=(random()-.5)*1e6,p=(random()-.5)*400000;
 for(let j=0;j<125;j++)assert.equal(a.wf_step(Math.round(clamp(angle(h-get(7)),-4096,4096)),Math.round(clamp(p-get(8),-4096,4096)),0,0),1);
 const yaw=random()*TAU,pitch=(random()-.5)*Math.PI*.88,dist=2**(11+random()*9);
 return [get(1)+Math.round(Math.sin(yaw)*Math.cos(pitch)*dist),get(2)+Math.round(Math.sin(pitch)*dist),get(3)-Math.round(Math.cos(yaw)*Math.cos(pitch)*dist)].map(BigInt);
}
function arrived(target){return Math.hypot(...target.map((v,i)=>Number(v)-get(i+1)))<2500&&Math.hypot(get(4),get(5),get(6))<300}
function readPlan(){return {index:Number(a.wf_goal_get(0)),ticks:Number(a.wf_goal_get(1)),work:Number(a.wf_goal_get(2)),lower:Number(a.wf_goal_get(3)),end:Array.from({length:10},(_,i)=>Number(a.wf_goal_get(i+10)))}}
const record={reference:[],exact:[],static:[],learned:[],k5:[],k10:[],k20:[]};
let parity=0,isolated=0,boundChecks=0;
function plan(target,incumbent,reference=false){
 const before=digest(),t=performance.now();
 const ok=reference?a.wf_goal_reference(...target):a.wf_goal_plan(...target,incumbent);
 const elapsed=performance.now()-t;assert.equal(digest(),before);isolated++;assert.equal(ok,1);
 const p=readPlan();assert.ok(p.ticks>=p.lower);boundChecks++;return {...p,ms:elapsed};
}
function follow(target,index,max=750){let n=0;while(!arrived(target)&&n<max){assert.equal(a.wf_goal_step(...target,index),1);n++}return n}
for(let i=0;i<8;i++){const t=scenario(i);plan(t,-1,true);plan(t,-1)}
for(let i=0;i<count;i++){
 let target=scenario(i);const ref=plan(target,-1,true),exact=plan(target,-1);
 assert.equal(ref.ticks,exact.ticks);assert.equal(ref.index,exact.index);assert.deepEqual(ref.end,exact.end);parity++;
 assert.equal(follow(target,exact.index,exact.ticks),exact.ticks);assert.ok(arrived(target));assert.deepEqual(pose(),exact.end);
 record.reference.push({ticks:ref.ticks,work:ref.work,ms:[ref.ms]});record.exact.push({ticks:exact.ticks,work:exact.work,ms:[exact.ms],lower:exact.lower});
 target=scenario(i);let ticks=follow(target,selector.staticIndex);assert.ok(arrived(target));record.static.push({ticks,work:0,ms:[]});
 target=scenario(i);const state={p:[get(1),get(2),get(3)],v:[get(4),get(5),get(6)],h:get(7),pitch:get(8)};const t=performance.now();const sel=selector.selectFeatures(goalFeatures(state,target.map(Number)));const ms=performance.now()-t;
 ticks=follow(target,sel);assert.ok(arrived(target));record.learned.push({ticks,work:0,ms:[ms]});
 for(const K of [5,10,20]){
  target=scenario(i);let incumbent=-1,total=0,work=0,lat=[];
  while(!arrived(target)&&total<750){
   const p=plan(target,incumbent);incumbent=p.index;work+=p.work;lat.push(p.ms);
   const n=Math.min(K,p.ticks);
   if(!n)break;
   total+=follow(target,incumbent,n);
  }
  assert.ok(arrived(target));assert.ok(total<=exact.ticks,"replan exceeded committed oracle incumbent");
  record["k"+K].push({ticks:total,work,ms:lat});
 }
}
function summary(rows){const mean=k=>rows.reduce((s,r)=>s+r[k],0)/rows.length;const times=rows.flatMap(r=>r.ms).sort((a,b)=>a-b);return {goals:rows.length,meanTicks:mean("ticks"),meanSpeculativeTicks:mean("work"),meanPlanningMs:rows.reduce((s,r)=>s+r.ms.reduce((a,b)=>a+b,0),0)/rows.length,p95ReplanMs:times.length?times[Math.floor(.95*(times.length-1))]:0,replans:times.length}}
const results=Object.fromEntries(Object.entries(record).map(([k,v])=>[k,summary(v)]));
let axis=[];
for(let i=0;i<128;i++){
 assert.equal(a.wf_init(),1);const d=2501+Math.floor((i+1)*1000000/128);
 const envelope=(n,k,cap=8192)=>Math.min(1000*k,cap,299+1000*(n-k));
 let n=1;while(Array.from({length:n},(_,k)=>envelope(n,k+1)).reduce((a,b)=>a+b,0)<=d-2500)n++;
 // Pick largest integer cap not overshooting tolerance; monotone profile.
 let lo=0,hi=8192;const distance=cap=>Array.from({length:n},(_,k)=>envelope(n,k+1,cap)).reduce((a,b)=>a+b,0);
 while(lo<hi){const mid=Math.floor((lo+hi+1)/2);if(distance(mid)<d+2500)lo=mid;else hi=mid-1}
 assert.ok(distance(lo)>d-2500&&distance(lo)<d+2500);
 for(let k=1;k<=n;k++)assert.equal(a.wf_step(0,0,envelope(n,k,lo),0),1);
 assert.ok(arrived([0n,0n,BigInt(-d)]));
 axis.push(n);
}
console.log(JSON.stringify({schema:"warpfield.v6.goal-benchmark.v1",wasmSha256:createHash("sha256").update(bytes).digest("hex"),seed,count,parity,isolated,boundChecks,results,planningSpeedup:results.reference.meanPlanningMs/results.exact.meanPlanningMs,axisAlignedOptimal:{cases:axis.length,meanTicks:axis.reduce((a,b)=>a+b,0)/axis.length,qualification:"Exact tick lower bound and feasible integer speed profile from rest, along initial negative Z, no boost; not arbitrary 3D global optimum."},qualification:"Full ECS reference and shared numerical Rust speculation use same 13 controllers; exact finite-family optimum. Node WASM timings, not browser or slowest-device guarantees."},null,2));
