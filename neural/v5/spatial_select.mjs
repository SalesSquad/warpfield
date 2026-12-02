import {GoalSelector,goalFeatures} from "./goal_runtime.mjs";
// Real source-pinned Warpfield Rust/WASM trajectory producer and closed-loop evaluator.
// The teacher is a conventional geometric controller. The trained policy is measured
// against the same teacher, not promoted merely for low imitation loss.
import fs from "node:fs";
import {once} from "node:events";
import {createHash} from "node:crypto";
const [mode,wasmPath,...rest]=process.argv.slice(2);
const bytes=fs.readFileSync(wasmPath);
const wasmSha256=createHash("sha256").update(bytes).digest("hex");
const {instance}=await WebAssembly.instantiate(bytes,{});
const abi=instance.exports,TAU=2*Math.PI;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const norm=a=>Math.hypot(...a);
const sub=(a,b)=>a.map((v,i)=>v-b[i]);
const angle=x=>((x+500000)%1000000+1000000)%1000000-500000;
function rng(seed){let s=(seed>>>0)||1;return ()=>{s^=s<<13;s^=s>>>17;s^=s<<5;return (s>>>0)/4294967296}}
function state(){const get=n=>Number(abi.wf_get(n));return {p:[get(1),get(2),get(3)],v:[get(4),get(5),get(6)],h:get(7),pitch:get(8)}}
function basis(s){const h=s.h*TAU/1e6,p=s.pitch*TAU/1e6;return [[Math.cos(h),0,Math.sin(h)],[-Math.sin(h)*Math.sin(p),Math.cos(p),Math.cos(h)*Math.sin(p)],[Math.sin(h)*Math.cos(p),Math.sin(p),-Math.cos(h)*Math.cos(p)]]}
function features(s,target){
 const delta=sub(target,s.p),d=norm(delta),u=delta.map(v=>v/Math.max(1,d)),axes=basis(s),p=s.pitch*TAU/1e6;
 return [...axes.map(a=>dot(u,a)),Math.log1p(d/1024)/8,...axes.map(a=>dot(s.v,a)/8192),Math.sin(p),Math.cos(p),Math.min(1,d/100000),norm(s.v)/8192,Math.min(1,d/5000)];
}
function teacher(s,target){
 const d=sub(target,s.p),dist=norm(d);
 if(dist<=1800)return [0,0,0];
 const yaw=angle(Math.atan2(d[0],-d[2])*1e6/TAU-s.h);
 const pitch=Math.atan2(d[1],Math.hypot(d[0],d[2]))*1e6/TAU-s.pitch;
 const alignment=clamp(dot(basis(s)[2],d)/Math.max(1,dist),0,1);
 return [clamp(Math.round(yaw*.18),-4096,4096)/4096,clamp(Math.round(pitch*.18),-4096,4096)/4096,clamp(Math.round(dist*.065*alignment**3),0,8192)/8192];
}
function step(action){const a=[clamp(Math.round(action[0]*4096),-4096,4096),clamp(Math.round(action[1]*4096),-4096,4096),clamp(Math.round(action[2]*8192),0,8192)];if(abi.wf_step(...a,0)!==1)throw Error("authority rejected control");return state()}
function scenario(random){
 if(abi.wf_init()!==1)throw Error("authority init");
 let s=state();const h=(random()-.5)*1e6,p=(random()-.5)*400000;
 for(let j=0;j<125;j++){const a=[clamp(angle(h-s.h)/4096,-1,1),clamp((p-s.pitch)/4096,-1,1),0];s=step(a)}
 const yaw=random()*TAU,pitch=(random()-.5)*Math.PI*.88,dist=2**(11+random()*9);
 const target=[s.p[0]+Math.sin(yaw)*Math.cos(pitch)*dist,s.p[1]+Math.sin(pitch)*dist,s.p[2]-Math.cos(yaw)*Math.cos(pitch)*dist];
 return {target,s,dist};
}
const success=(s,t)=>norm(sub(t,s.p))<2500&&norm(s.v)<300;
function trajectoryRow(s,target,random){
 const f=features(s,target),a=teacher(s,target);
 const applied=random()<.15?[clamp(a[0]+(random()-.5)*.8,-1,1),clamp(a[1]+(random()-.5)*.8,-1,1),clamp(a[2]+(random()-.5)*.4,0,1)]:a;
 const next=step(applied),axes=basis(s),dv=sub(next.v,s.v),dp=sub(next.p,s.p);
 const dyn=[...axes.map(x=>dot(dp,x)/8192),...axes.map(x=>dot(dv,x)/1000)];
 return {row:[...f,...a,...applied,...dyn],next};
}
function model(raw){
 const layer=n=>{const a=raw[n];const w=Buffer.from(a.data,"base64"),v=new Float32Array(w.length/4);for(let i=0;i<v.length;i++)v[i]=w.readFloatLE(i*4);return {shape:a.shape,v}};
 const layers=["w1","b1","w2","b2","w3","b3"].map(layer);
 return x=>{
  let z=x;
  for(let k=0;k<6;k+=2){const w=layers[k],b=layers[k+1],n=w.shape[0],m=w.shape[1],y=new Float32Array(m);for(let j=0;j<m;j++){let v=b.v[j];for(let i=0;i<n;i++)v+=z[i]*w.v[i*m+j];y[j]=k<4?Math.max(0,v):v}z=y}
  return z;
 };
}

// V5: bounded policy-family search + learned instance-conditioned selector.
// Original V3 source helpers above are retained verbatim; source pinned in README.
const variants=[{id:"v3-teacher",original:true}];
for(const turn of [.18,.55,1])for(const gain of [.065,.3])for(const power of [1,3])variants.push({id:"t"+turn+"-g"+gain+"-p"+power,turn,gain,power});
function controller(v,s,target){
 if(v.original)return teacher(s,target);
 const delta=sub(target,s.p),d=norm(delta);
 if(d<=1800)return [0,0,0];
 const yaw=angle(Math.atan2(delta[0],-delta[2])*1e6/TAU-s.h);
 const pitch=Math.atan2(delta[1],Math.hypot(delta[0],delta[2]))*1e6/TAU-s.pitch;
 const dy=clamp(Math.round(yaw*v.turn),-4096,4096),dp=clamp(Math.round(pitch*v.turn),-4096,4096);
 const next={...s,h:s.h+dy,pitch:clamp(s.pitch+dp,-250000,250000)};
 const align=clamp(dot(basis(next)[2],delta)/Math.max(d,1),0,1);
 const braking=Math.sqrt(2*650*Math.max(0,d-1700));
 return [dy/4096,dp/4096,Math.min(8192,v.gain*d,braking)*align**v.power/8192];
}
function episode(seed,index,choose){
 const random=rng(seed^Math.imul(index+1,0x85ebca6b));
 let {s,target,dist}=scenario(random);const x=features(s,target);const policy=choose(x);
 let reached=false,ticks=0,path=0;
 for(;ticks<750;ticks++){
  const before=s;s=step(policy(s,target));path+=norm(sub(s.p,before.p));
  if(success(s,target)){reached=true;ticks++;break}
 }
 const final=norm(sub(target,s.p));
 return {x,success:reached,ticks,path,final,initial:dist,cost:reached?ticks:750+Math.min(750,final/1000)};
}
function stats(rows){
 return {episodes:rows.length,success:rows.filter(r=>r.success).length,meanTicks:rows.reduce((s,r)=>s+r.ticks,0)/rows.length,meanCost:rows.reduce((s,r)=>s+r.cost,0)/rows.length,meanPath:rows.reduce((s,r)=>s+r.path,0)/rows.length,meanFinal:rows.reduce((s,r)=>s+r.final,0)/rows.length};
}
if(mode==="collect"){
 const [seedRaw,episodesRaw]=rest,seed=Number(seedRaw),episodes=Number(episodesRaw);
 if(!Number.isSafeInteger(seed)||!Number.isSafeInteger(episodes)||episodes<1||episodes>4096)throw Error("episode bound");
 const rows=[];
 for(let i=0;i<episodes;i++){
  const outcomes=variants.map(v=>episode(seed,i,()=>((s,t)=>controller(v,s,t))));
  rows.push({x:outcomes[0].x,outcomes:outcomes.map(({x,...r})=>r)});
 }
 console.log(JSON.stringify({schema:"warpfield.v5.spatial.selection-data.v1",wasmSha256,seed,variants,rows}));
}else if(mode==="verify"){
 const [seedRaw,episodesRaw,selectorPath,directPath]=rest,seed=Number(seedRaw),episodes=Number(episodesRaw);
 if(!Number.isSafeInteger(seed)||!Number.isSafeInteger(episodes)||episodes<1||episodes>2048)throw Error("episode bound");
 const a=JSON.parse(fs.readFileSync(selectorPath,"utf8"));
 if(a.wasmSha256!==wasmSha256||a.variants.length!==variants.length||a.variants.some((v,i)=>Object.keys(variants[i]).some(k=>v[k]!==variants[i][k])))throw Error("selector binding");
 const predict=model(a.selector),portable=new GoalSelector(a);const count=new Array(variants.length).fill(0);
 const routes={original:[],static:[],learned:[],oracle:[]};
 const direct=directPath?model(JSON.parse(fs.readFileSync(directPath,"utf8")).policy):null;
 if(direct)routes.direct=[];
 for(let i=0;i<episodes;i++){
  const outcomes=variants.map(v=>episode(seed,i,()=>((s,t)=>controller(v,s,t))));
  const q=predict(outcomes[0].x);let chosen=0;for(let j=1;j<q.length;j++)if(q[j]<q[chosen])chosen=j;count[chosen]++;
  if(portable.selectFeatures(outcomes[0].x)!==chosen)throw Error("portable selector divergence");
  const result=episode(seed,i,()=>((s,t)=>portable.action(chosen,s,t)));
  if(result.cost!==outcomes[chosen].cost||result.ticks!==outcomes[chosen].ticks)throw Error("nonreproducible selector");
  routes.original.push(outcomes[0]);routes.static.push(outcomes[a.staticIndex]);routes.learned.push(result);routes.oracle.push(outcomes.reduce((b,r)=>r.cost<b.cost?r:b));
  if(direct)routes.direct.push(episode(seed,i,()=>((s,t)=>Array.from(direct(features(s,t))))));
 }
 const paired={};
 for(const baseline of Object.keys(routes).filter(k=>k!=="learned")){
  const diff=routes[baseline].map((r,i)=>r.cost-routes.learned[i].cost),random=rng(seed^0xfedcba98),boot=[];
  for(let i=0;i<2000;i++){let sum=0;for(let j=0;j<diff.length;j++)sum+=diff[Math.floor(random()*diff.length)];boot.push(sum/diff.length)}
  boot.sort((a,b)=>a-b);paired[baseline]={wins:diff.filter(x=>x>0).length,ties:diff.filter(x=>x===0).length,losses:diff.filter(x=>x<0).length,meanCostSaved:diff.reduce((a,b)=>a+b,0)/diff.length,pairedBootstrap95:[boot[50],boot[1949]]};
 }
 console.log(JSON.stringify({schema:"warpfield.v5.spatial.selection-verification.v1",wasmSha256,seed,episodes,staticIndex:a.staticIndex,staticVariant:variants[a.staticIndex],selectionCounts:count,results:Object.fromEntries(Object.entries(routes).map(([k,v])=>[k,stats(v)])),paired,portableRuntime:true,qualification:"Learned selector chooses a conventional controller, not pure neural control. Oracle runs every variant and is not deployment latency. Exact in-game WASM only."},null,2));
}else throw Error("collect or verify");
