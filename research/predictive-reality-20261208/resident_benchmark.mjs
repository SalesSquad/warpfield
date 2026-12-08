import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import {ResidentDag} from "./resident_dag.mjs";
import {createWasmSim} from "../../vendor/omnigenesis/runtime/sim/wasm.js";
const dir=new URL("../../public/living-atlas/",import.meta.url);
const read=n=>new Uint8Array(readFileSync(new URL(n,dir)));
const sha=b=>createHash("sha256").update(b).digest("hex");
const wasm=read("og_sim.wasm"),grid=read("grid.bin"),worldText=new TextDecoder().decode(read("world.json"));
const world=JSON.parse(worldText);
const source={wasm,grid,worldText,seed:world.seed,expected:{wasm:"75548b81ff79fbefe17a899cb29ea0bb1e6efd6728ae45d8e3c44b4905d2e53e",grid:"48d02adfcf364dbf6fb8d1f3cded4370c8b01b01c3752d1871c38e9bb1eec6c8",world:"78208d4754582ba4b70ca55a1a81b96757dd9cb65f573033e740eec84ee10e50"}};
const manifest=JSON.parse(readFileSync(new URL("manifest.json",dir)));
console.log("source",JSON.stringify(source.expected));
const t=count=>({kind:"ticks",count});
const weather=weather=>({kind:"weather",weather});
const call=(agent,x,z)=>({kind:"call",agent,x,z});
const template=[t(120),weather("rain"),t(120),t(120),call(3,10,10),t(120)];
const branches=Array.from({length:48},(_,i)=>[...template,call(3,(i%8)*3-12,Math.floor(i/8)*3-9),t(120),t(120)]);
const edit=structuredClone(branches);edit[17][6]=call(3,12,14);
const invalid=[[...template,call(999999,0,0),t(30)]];
const base=await ResidentDag.create(source,0),cached=await ResidentDag.create(source,1024);
const root=base.genesis();assert.deepEqual(root,cached.genesis());
const direct=await createWasmSim({world,worldText,gridBytes:grid.slice().buffer},{verifiedBytes:wasm.slice().buffer,seed:world.seed});
function directReplay(start,inputs){
 return inputs.map(events=>{
  assert.ok(direct.restore(start.bytes));assert.deepEqual(direct.save(),start.bytes);
  const trace=[];
  for(const event of events){
   let code=null,refused=false,reason=null;
   if(event.kind==="ticks")direct.tick(event.count);
   else if(event.kind==="call"&&!direct.snapshot().agents.some(a=>a.id===event.agent&&a.kind==="villager")){refused=true;reason="unknown_villager"}
   else{
    const reply=direct.command(event.kind==="call"?{cmd:"call",agent:event.agent,x:event.x,z:event.z}:{cmd:"set_weather",kind:event.weather});
    assert.ok(reply.ok);code=reply.code;
   }
   trace.push({receipt:{kind:event.kind,code,refused,reason,tick:direct.tickCount(),hash:direct.hash()},bytes:direct.save()});
   if(refused)break;
  }
  return {trace,completed:trace.length===events.length&&!trace.at(-1).receipt.refused};
 });
}
const a=base.evaluate(root,branches),b=cached.evaluate(root,branches);assert.deepEqual(a.results,b.results);assert.deepEqual(directReplay(root,branches),b.results);
const changed=base.evaluate(root,edit),fast=cached.evaluate(root,edit);assert.deepEqual(changed.results,fast.results);assert.deepEqual(directReplay(root,edit),fast.results);
const refused=base.evaluate(root,invalid),r=cached.evaluate(root,invalid);assert.deepEqual(refused.results,r.results);assert.equal(r.results[0].completed,false);assert.equal(r.results[0].trace.at(-1).receipt.refused,true);assert.deepEqual(directReplay(root,invalid),r.results);
const branchRoot=changed.results[0].trace[0];const newRoot={bytes:branchRoot.bytes,tick:branchRoot.receipt.tick,hash:branchRoot.receipt.hash};
const c=base.evaluate(newRoot,[[t(120),t(30)]]),d=cached.evaluate(newRoot,[[t(120),t(30)]]);assert.deepEqual(c.results,d.results);assert.equal(d.work.reset,true);assert.equal(d.work.cacheHits,0);
// Same clock, different queued command. Source hash may or may not cover
// pending data; cache requires exact byte equality regardless.
assert.ok(direct.restore(root.bytes));assert.ok(direct.command({cmd:"set_weather",kind:"rain"}).ok);
const queued={bytes:direct.save(),tick:direct.tickCount(),hash:direct.hash()};
assert.equal(queued.tick,root.tick);assert.notDeepEqual(queued.bytes,root.bytes);
const pending=cached.evaluate(queued,[[t(120),t(30)]]);assert.equal(pending.work.reset,true);assert.equal(pending.work.cacheHits,0);
assert.deepEqual(pending.results,directReplay(queued,[[t(120),t(30)]]));
const e=cached.evaluate(root,branches);assert.deepEqual(e.results,a.results);assert.equal(e.work.reset,true);
const returned=e.results[0].trace[0].bytes;returned[0]^=1;assert.deepEqual(cached.evaluate(root,branches).results,a.results);
const small=await ResidentDag.create(source,4);assert.deepEqual(small.evaluate(root,branches).results,a.results);assert.ok(small.size.nodes<=4);
const before=small.size;assert.throws(()=>small.evaluate(root,[[t(121)]]),/unsupported/);assert.deepEqual(small.size,before);
const badRoot={...root,bytes:root.bytes.slice()};badRoot.bytes[0]^=255;
const bad=await ResidentDag.create(source,8);assert.throws(()=>bad.evaluate(badRoot,[[t(1)]]));assert.equal(bad.size.faulted,true);assert.throws(()=>bad.evaluate(root,[[t(1)]]),/faulted/);
await assert.rejects(ResidentDag.create({...source,expected:{...source.expected,wasm:"0".repeat(64)}}),/source binding/);
const trial={dense:[],dag:[]};
for(let i=0;i<8;i++){
 const c1=await ResidentDag.create(source,0),c2=await ResidentDag.create(source,1024);
 for(const [name,engine] of i%2?[["dag",c2],["dense",c1]]:[["dense",c1],["dag",c2]]){
  const start=performance.now();const p=engine.evaluate(root,branches),q=engine.evaluate(root,edit);trial[name].push(performance.now()-start);
  assert.deepEqual(p.results,a.results);assert.deepEqual(q.results,changed.results);
 }
}
const med=x=>{const a=[...x].sort((a,b)=>a-b);return(a[3]+a[4])/2};
const countBytes=r=>r.results.reduce((n,b)=>n+b.trace.reduce((m,s)=>m+s.bytes.length,0),0);
const receipt={schema:"warpfield.resident-event-dag/v1",source:source.expected,seed:world.seed,packSha256:manifest.packSha256,root:{tick:root.tick,hash:root.hash,bytes:root.bytes.length},branches:branches.length,eventsPerBranch:branches[0].length,first:{dense:a.work,dag:b.work},edit:{dense:changed.work,dag:fast.work},refusal:r.work,changedRoot:d.work,exactEventStates:a.results.reduce((n,b)=>n+b.trace.length,0)+changed.results.reduce((n,b)=>n+b.trace.length,0),exactStateBytes:countBytes(a)+countBytes(changed),sameTickChangedRoot:{reset:pending.work.reset,hashEqual:queued.hash===root.hash,cacheHits:pending.work.cacheHits},directReplayExact:true,cache:cached.size,timingSamplesMs:trial,medianMs:{dense:med(trial.dense),dag:med(trial.dag)},scope:"Original pinned og-sim WASM in private Node instances; exact save bytes plus tick/hash/code at every returned event boundary; cache disabled comparison executes all events, not live Timeline. Timings include restore/save/copy, two request rounds, exclude WASM compilation and assertions."};
writeFileSync(process.argv[2],JSON.stringify(receipt,null,2)+"\n");console.log(JSON.stringify(receipt,null,2));
