import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";
import {advise,PLANNER_SHA} from "./adaptive_fleet_plan.mjs";
const root=new URL("./fleet-evidence/v6-adaptive-fleet/",import.meta.url);
const read=name=>readFileSync(new URL(name,root));
const hash=x=>createHash("sha256").update(x).digest("hex");
const plannerPath=process.env.NEXUS_ELASTIC_PLANNER;
assert.ok(plannerPath,"NEXUS_ELASTIC_PLANNER must identify the original pinned planner");
assert.equal(hash(readFileSync(plannerPath)),PLANNER_SHA);
const {planElasticRound,elasticRoundSelfTest}=await import(pathToFileURL(resolve(plannerPath)).href);
const owner=JSON.parse(read("manual-admission.json"));
const raw= ["pro","mini"].map(k=>read(k+"-fresh-profile.json"));
const captured=JSON.parse(read("plan.json"));
const asOf=captured.input.asOf;
const encode=x=>Buffer.from(JSON.stringify(x));
const run=(a=owner,p=raw,now=asOf)=>advise(encode(a),p,now,planElasticRound);
const mutate=(fn)=>{const a=structuredClone(owner);fn(a);return a;};
const withProfile=(i,fn)=>{const p=raw.map(x=>JSON.parse(x));fn(p[i]);const r=p.map(encode);const a=structuredClone(owner);for(const q of r){const w=JSON.parse(q).worker;const s=a.slots.find(s=>s.worker===w);if(s)s.measurementSha256=hash(q);}return [a,r];};
test("exact captured advice from original planner and receipt bytes",()=>{
  for(const s of owner.slots)assert.equal(hash(read(s.worker+"-fresh-observation.txt")),s.observationSha256);
  const a=advise(read("manual-admission.json"),raw,asOf,planElasticRound);
  assert.deepEqual(a,captured);
  assert.equal(a.advice.status,"complete_round_planned");
  assert.deepEqual(a.advice.manifest.shards.map(s=>[s.worker,s.start,s.count]),[["mini",0,512],["pro",512,256]]);
  assert.equal(a.routes.pro.noGpu,true);assert.equal(a.routes.mini.residentDepth,4);
  assert.equal(a.dispatchAuthorized,false);
});
test("stale, future, mismatched and duplicate measurement rejected",()=>{
  assert.throws(()=>run(owner,raw,"2026-12-09T00:00:00Z"),/stale_measurement/);
  assert.throws(()=>run(owner,raw,"2026-12-07T00:00:00Z"),/stale_measurement/);
  assert.throws(()=>run(...withProfile(0,p=>p.weightsSha256="a".repeat(64))),/measurement_binding/);
  assert.throws(()=>run(owner,[raw[0],raw[0]]),/duplicate_or_invalid_profile/);
  assert.throws(()=>run(mutate(a=>a.slots[0].measurementSha256="a".repeat(64))),/slot_binding/);
});
test("unqualified timing or parity cannot select a route",()=>{
  assert.throws(()=>run(...withProfile(1,p=>p.rows[0].p95Ms=1)),/timing/);
  assert.throws(()=>run(...withProfile(1,p=>p.rows[0].relativeL2=.1)),/parity/);
  assert.throws(()=>run(...withProfile(1,p=>p.chosen="resident-2")),/selected_route/);
});
test("battery GPU and insufficient capacity defer the entire round",()=>{
  const a=mutate(a=>a.slots.find(s=>s.worker==="mini").power="battery");
  assert.equal(run(a).advice.status,"defer_incomplete_round");
  assert.equal(run(a).advice.manifest,null);
  assert.equal(run(mutate(a=>a.slots.find(s=>s.worker==="mini").maxQuanta=3)).advice.status,"defer_incomplete_round");
  assert.equal(run(mutate(a=>a.slots.find(s=>s.worker==="mini").healthClear=false)).advice.status,"defer_incomplete_round");
});
test("manual adapter cannot acquire dispatch or optimizer authority",()=>{
  assert.throws(()=>run(mutate(a=>a.dispatchAuthorized=true)),/advisory_only/);
  assert.throws(()=>run(mutate(a=>a.optimizerUpdateAuthorized=true)),/advisory_only/);
  assert.throws(()=>run(mutate(a=>a.slots[0].manualScopeApproved=false)),/bounded_manual_scope/);
});
test("original Nexus planner independent enumeration",()=>{
 const r=elasticRoundSelfTest();assert.equal(r.scenarios,20000);assert.equal(r.dispatches,0);
 console.log(JSON.stringify(r));
});
