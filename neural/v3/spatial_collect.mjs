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
if(mode==="collect"){
 const [seedRaw,startRaw,countRaw,batchRaw]=rest;const seed=Number(seedRaw),start=Number(startRaw),count=Number(countRaw),B=Number(batchRaw);
 if(![seed,start,count,B].every(Number.isSafeInteger)||start<0||count<=0||B<16||B>2048)throw Error("bounds");
 for(let batch=start;batch<start+count;batch++){
  const random=rng(seed^Math.imul(batch+1,0x9e3779b9));let {s,target}=scenario(random);let age=0;
  // Varied burn-in exposes both transit and near-target control states.
  const warm=Math.floor(random()*220);for(let j=0;j<warm;j++){s=step(teacher(s,target));if(success(s,target)){({s,target}=scenario(random));break}}
  const out=Buffer.alloc(B*24*4);
  for(let i=0;i<B;i++){
   if(age>420||success(s,target)){({s,target}=scenario(random));age=0}
   const r=trajectoryRow(s,target,random);s=r.next;age++;
   if(r.row.length!==24||r.row.some(v=>!Number.isFinite(v)))throw Error("bad row");
   r.row.forEach((v,j)=>out.writeFloatLE(v,(i*24+j)*4));
  }
  if(!process.stdout.write(out))await once(process.stdout,"drain");
 }
}else if(mode==="evaluate"){
 const [seedRaw,episodesRaw]=rest;const seed=Number(seedRaw),episodes=Number(episodesRaw);
 const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);const checkpoint=JSON.parse(Buffer.concat(chunks).toString());
 if(checkpoint.wasmSha256!==wasmSha256)throw Error("WASM mismatch");
 const predict=model(checkpoint.policy);
 const dynamics=model(checkpoint.dynamics);
 const report={schema:"warpfield.spatial.closed-loop.v1",wasmSha256,episodes,seed,results:{}};
 for(const route of ["teacher","learned"]){
  let wins=0,steps=0,final=0,initial=0,err=0,n=0,path=0;
  for(let e=0;e<episodes;e++){
   const random=rng(seed^Math.imul(e+1,0x85ebca6b));let {s,target,dist}=scenario(random);initial+=dist;
   let reached=false;
   for(let j=0;j<750;j++){
    const f=features(s,target);const a=route==="teacher"?teacher(s,target):Array.from(predict(f));
    a[0]=clamp(a[0],-1,1);a[1]=clamp(a[1],-1,1);a[2]=clamp(a[2],0,1);
    const pred=dynamics([...f,...a]),before=s,axes=basis(s);s=step(a);path+=norm(sub(s.p,before.p));
    const dp=sub(s.p,before.p),dv=sub(s.v,before.v);const actual=[...axes.map(x=>dot(dp,x)/8192),...axes.map(x=>dot(dv,x)/1000)];
    err+=actual.reduce((v,x,i)=>v+(pred[i]-x)**2,0);n+=6;steps++;
    if(success(s,target)){reached=true;break}
   }
   wins+=Number(reached);final+=norm(sub(target,s.p));
  }
  report.results[route]={success:wins/episodes,successCount:wins,meanSteps:steps/episodes,meanFinalDistance:final/episodes,meanInitialDistance:initial/episodes,meanPathDistance:path/episodes,dynamicsRMSE:Math.sqrt(err/n)};
 }
 console.log(JSON.stringify(report));
}else throw Error("mode must be collect or evaluate");
