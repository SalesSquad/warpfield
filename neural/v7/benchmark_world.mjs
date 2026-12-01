// Independent portable world qualification. Fetch exact source-bound WASM in RAM.
// The geometry checker here is separately written double-precision segment distance.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
const [ref,countRaw="128"]=process.argv.slice(2);
assert.match(ref,/^[a-f0-9]{40}$/);const count=Number(countRaw);assert.ok(Number.isInteger(count)&&count>0&&count<=512);
const f=JSON.parse(execFileSync("gh",["api","repos/SalesSquad/warpfield/contents/src/lib/authority/warp_core.wasm?ref="+ref],{maxBuffer:8*1024*1024})),bytes=Buffer.from(f.content,"base64");
assert.equal(createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex"),f.sha);
const mod=await WebAssembly.compile(bytes),a=(await WebAssembly.instantiate(mod,{})).exports;
const init=seed=>{assert.equal(a.wf_init(),1);assert.equal(a.wf_scene_install(seed,0n,0n,0n),1)};
const pos=()=>[1,2,3].map(i=>Number(a.wf_get(i))),obj=i=>[1,2,3].map(j=>Number(a.wf_scene_get(i,j))),digest=()=>a.wf_get(10);
const distance=(p,q,ha,hb)=>{const u=p.map((v,i)=>v-ha[i]),v=q.map((v,i)=>v-hb[i]),d=v.map((n,i)=>n-u[i]),dd=d.reduce((s,n)=>s+n*n,0),t=dd?Math.max(0,Math.min(1,-u.reduce((s,n,i)=>s+n*d[i],0)/dd)):0;return Math.hypot(...u.map((n,i)=>n+t*d[i]))};
const templates=[
 [[1,2048,0],[3,0,0],[0,1,0],[4,60,0],[5,0,0]],
 [[1,2048,0],[3,0,0],[6,3,0],[5,0,0]],
 [[1,2048,0],[2,40960,120],[5,0,0]],
 [[1,2048,0],[3,1,0],[0,2,0],[4,30,0],[5,0,0]],
];
const metrics={accepted:0,rejected:0,ticks:0,compiledTicks:0,runs:0,detours:0,independentSweptChecks:0,verifiedDigests:0,snapshotMatches:0,baselineDirectAccepted:0,baselineDirectRejected:0};
const byKind=templates.map(()=>({attempted:0,accepted:0,ticks:0})),times=[],hash=createHash("sha256");
for(let i=0;i<count;i++){
 const seed=(20261267+i*2654435761)>>>0,template=i%templates.length;init(seed);
 if(template===0){
  const t=obj(1).map(BigInt),d0=digest(),ok=a.wf_goal_plan(...t,-1);
  let safe=false;
  if(ok){assert.equal(a.wf_fork_begin(),1);const ticks=Number(a.wf_goal_get(1)),index=Number(a.wf_goal_get(0));safe=ticks===0||a.wf_fork_goal_n(...t,index,ticks)===1}
  assert.equal(digest(),d0);metrics[safe?"baselineDirectAccepted":"baselineDirectRejected"]++;a.wf_clear_branches();
 }
 const start=digest();assert.equal(a.wf_program_begin(),1);byKind[template].attempted++;
 const now=performance.now();let valid=true;
 for(const [op,x,y] of templates[template])if(a.wf_program_op(op,BigInt(x),BigInt(y))!==1){valid=false;break}
 if(valid)valid=a.wf_program_finalize()===1;
 times.push(performance.now()-now);assert.equal(digest(),start);
 if(!valid){metrics.rejected++;a.wf_program_cancel();hash.update(JSON.stringify([seed,template,"rejected"])+"\n");continue}
 const n=Number(a.wf_program_get(0)),end=a.wf_program_get(2),margin=Number(a.wf_program_get(21));
 metrics.accepted++;byKind[template].accepted++;byKind[template].ticks+=n;metrics.ticks+=n;metrics.compiledTicks+=Number(a.wf_program_get(6));metrics.runs+=Number(a.wf_program_get(5));metrics.detours+=Number(a.wf_program_get(7));
 assert.ok(n>0&&n<=3600);assert.equal(a.wf_program_commit(start,end),1);
 for(let k=0;k<n;k++){
  const p=pos(),before=Array.from({length:5},(_,j)=>obj(j+5));assert.equal(a.wf_program_step(),1);const q=pos(),after=Array.from({length:5},(_,j)=>obj(j+5));
  for(let j=0;j<5;j++){const r=Number(a.wf_scene_get(j+5,4))+margin;assert.ok(distance(p,q,before[j],after[j])>r-1e-7,"independent collision violation");metrics.independentSweptChecks++}
 }
 assert.equal(digest(),end);metrics.verifiedDigests++;
 const home=obj(0);assert.ok(Math.hypot(...pos().map((p,j)=>p-home[j]))<2500);
 const snapshot=Array.from({length:a.wf_snapshot_begin()},(_,j)=>a.wf_snapshot_byte(j));
 const restored=(await WebAssembly.instantiate(mod,{})).exports;assert.equal(restored.wf_init(),1);assert.equal(restored.wf_restore_begin(snapshot.length),1);
 snapshot.forEach((v,j)=>assert.equal(restored.wf_restore_byte(j,v),1));assert.equal(restored.wf_restore_finish(end),1);assert.equal(restored.wf_scene_install(seed,0n,0n,0n),1);assert.equal(restored.wf_get(10),end);
 for(let j=0;j<10;j++)for(let field=0;field<5;field++)assert.equal(restored.wf_scene_get(j,field),a.wf_scene_get(j,field));metrics.snapshotMatches++;
 hash.update(JSON.stringify([seed,template,n,end.toString(),pos()])+"\n");
}
times.sort((a,b)=>a-b);
console.log(JSON.stringify({schema:"warpfield.v7.world-qualification.v1",sourceSha:ref,wasmSha256:createHash("sha256").update(bytes).digest("hex"),count,metrics,byKind,meanCompileMs:times.reduce((a,b)=>a+b,0)/count,p95CompileMs:times[Math.floor(.95*(count-1))],outputSha256:hash.digest("hex"),qualification:"Four agent-authored typed mission families over rotated/jittered deterministic worlds; independent per-tick swept geometry check and fresh WASM snapshot restore. No unrestricted geography, global optimum or real-world collision guarantee."},null,2));
