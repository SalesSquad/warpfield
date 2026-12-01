// Standalone streamed qualification: no checkout, install or workload file writes.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
const [ref,seedRaw="20261260",countRaw="4000"]=process.argv.slice(2);
if(!/^[a-f0-9]{40}$/.test(ref??""))throw Error("exact source SHA required");
const file=JSON.parse(execFileSync("gh",["api","repos/SalesSquad/warpfield/contents/src/lib/authority/warp_core.wasm?ref="+ref],{maxBuffer:8*1024*1024}));
const bytes=Buffer.from(file.content,"base64"),gitHash=createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
assert.equal(gitHash,file.sha);
const {instance}=await WebAssembly.instantiate(bytes,{}),a=instance.exports;
const seed=Number(seedRaw),count=Number(countRaw);assert.ok(Number.isInteger(count)&&count>0&&count<=10000);
function rng(seed){let s=seed>>>0||1;return ()=>{s^=s<<13;s^=s>>>17;s^=s<<5;return s>>>0}}
const rand=rng(seed),cases=[];
for(let i=0;i<count;i++){
 const warm=Array.from({length:5},()=>[rand()%8193-4096,rand()%8193-4096,rand()%8193,rand()%2]);
 const mode=i%4,control=[mode===2?rand()%8193-4096:0,mode===2?rand()%8193-4096:0,mode===2?0:rand()%8193,rand()%2,1+rand()%750];
 if(mode===3){control[0]=rand()%8193-4096;control[1]=rand()%8193-4096;control[2]=1+rand()%8192}
 cases.push({warm,control,mode});
}
let compiled=0,fallback=0,allTicks=0;const slow=[],fast=[],pureSlow=[],pureFast=[],d=createHash("sha256");
function begin(c){assert.equal(a.wf_init(),1);for(const w of c.warm)assert.equal(a.wf_step(...w),1);assert.equal(a.wf_preview_begin(),1)}
const pose=()=>Array.from({length:10},(_,i)=>a.wf_preview_get(i).toString());
for(const c of cases.slice(0,20)){begin(c);a.wf_preview_step_n(...c.control);begin(c);a.wf_preview_scalar_step_n(...c.control)}
for(const c of cases){
 begin(c);let t=performance.now();assert.equal(a.wf_preview_scalar_step_n(...c.control),1);const sm=performance.now()-t,expected=pose();
 begin(c);const live=a.wf_get(10);t=performance.now();assert.equal(a.wf_preview_step_n(...c.control),1);const fm=performance.now()-t,actual=pose();
 assert.deepEqual(actual,expected);assert.equal(a.wf_get(10),live);d.update(JSON.stringify(actual)+"\n");
 const n=Number(a.wf_macro_stat(0)),m=Number(a.wf_macro_stat(1));assert.equal(n+m,c.control[4]);
 compiled+=n;fallback+=m;allTicks+=n+m;slow.push(sm);fast.push(fm);if(n){pureSlow.push(sm);pureFast.push(fm)}
}
const stats=(s,f)=>{const a=s.reduce((x,y)=>x+y,0),b=f.reduce((x,y)=>x+y,0);return {cases:s.length,scalarTotalMs:a,compiledTotalMs:b,speedup:a/b}};
console.log(JSON.stringify({schema:"warpfield.v7.macro-benchmark.v1",sourceSha:ref,wasmGitBlob:file.sha,wasmSha256:createHash("sha256").update(bytes).digest("hex"),seed,cases:count,exactMatches:count,allTicks,compiledTicks:compiled,scalarFallbackTicks:fallback,all:stats(slow,fast),eligible:stats(pureSlow,pureFast),outputSha256:d.digest("hex"),host:process.arch,qualification:"Speculative numerical repeat only; live ECS receipts remain per-tick. Constant target vector interior or zero-speed rotation; boundary/variable target fallback."},null,2));
