/** Offline intent and abstention evaluation. No model/provider calls, no human
 * provenance invented. Human sealed manifests are supplied by an independent custodian.
 * All accepted predictions execute on an isolated real authority, never the product. */
import fs from "node:fs";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {SubwordPlanner} from "../../src/lib/neural/subword.ts";
import {FlightAuthority} from "../../src/lib/authority/runtime.ts";
import {MissionController} from "../../src/lib/authority/mission.ts";
import {decodeLegs} from "../../src/lib/authority/preview-types.ts";
import {AtomPlanner,composeTyped} from "../v5/atom_runtime.mjs";
const hash=b=>createHash("sha256").update(b).digest("hex");
function readSealed(path,expected){
 const raw=fs.readFileSync(path);if(hash(raw)!==expected)throw Error("sealed manifest hash mismatch");
 const a=JSON.parse(raw);
 if(a.schema!=="warpfield.v6.sealed-set.v1"||a.provenance!=="independent-human"||!Array.isArray(a.rows))throw Error("external independent-human manifest required");
 const ids=new Set(),prompts=new Set(),writers=new Set(),languages=new Set();
 for(const r of a.rows){
  if(typeof r.id!=="string"||!r.id||ids.has(r.id)||typeof r.writer!=="string"||!/^writer-[A-Za-z0-9_-]+$/.test(r.writer)||typeof r.prompt!=="string"||!r.prompt||prompts.has(r.prompt)||!["nav","mission"].includes(r.kind)||typeof r.language!=="string"||!["execute","abstain"].includes(r.expectation))throw Error("invalid sealed row");
  ids.add(r.id);prompts.add(r.prompt);writers.add(r.writer);languages.add(r.language);
  if(r.expectation==="execute")decodeLegs(r.actions,r.kind);
  else if(r.actions!==undefined)throw Error("abstention must not carry executable target");
 }
 return {...a,sha256:expected,writers,languages,prompts};
}
function requireSealed(cal,test){
 if([...cal.writers].some(w=>test.writers.has(w))||[...cal.prompts].some(p=>test.prompts.has(p)))throw Error("calibration/test authors and prompts must be disjoint");
 for(const [a,exec,abstain,minAuthors] of [[cal,300,300,1],[test,600,300,6]]){
  if(a.writers.size<minAuthors||a.languages.size<4||a.rows.filter(r=>r.expectation==="execute").length<exec||a.rows.filter(r=>r.expectation==="abstain").length<abstain)throw Error("sealed author/language/row minimum not met");
 }
}
function syntheticRows(a){
 return a.rows.filter(r=>r.kind!=="log").map((r,i)=>({id:"synthetic-"+i,language:r.lang,kind:r.kind,prompt:r.prompt,expectation:r.abstain?"abstain":"execute",actions:r.actions}));
}
function decision(planner,row){
 const t=performance.now();
 try {
  const result=planner.predict(row.prompt),legs=decodeLegs(result.actions,row.kind);
  const confidence=result.confidence?.length?Math.min(...result.confidence):0;
  return {actions:result.actions,legs,confidence,ms:performance.now()-t};
 }catch{return {legs:null,confidence:0,ms:performance.now()-t}}
}
function gateMetrics(rows,decisions,threshold){
 let wrong=0,coverage=0,correct=0,requested=0,must=0;
 for(let i=0;i<rows.length;i++){
  const r=rows[i],d=decisions[i],clear=d.legs!==null&&d.confidence>=threshold;
  if(r.expectation==="abstain"){must++;wrong+=Number(clear)}
  else{requested++;coverage+=Number(clear);correct+=Number(clear&&JSON.stringify(d.actions)===JSON.stringify(r.actions))}
 }
 return {threshold,wrongClearance:wrong,mustAbstain:must,executable:requested,coverage:coverage/Math.max(1,requested),exactAccepted:correct/Math.max(1,requested)};
}
function thresholdFor(rows,ds){
 const candidates=Array.from({length:101},(_,i)=>gateMetrics(rows,ds,i/100));
 const eligible=candidates.filter(r=>r.wrongClearance===0&&r.coverage>=.6);
 return eligible.sort((a,b)=>b.exactAccepted-a.exactAccepted||b.coverage-a.coverage||a.threshold-b.threshold)[0]??null;
}
function closePose(a,b){
 const pos=Math.hypot(...a.slice(1,4).map((v,i)=>v-b[i+1]));
 const vel=Math.hypot(...a.slice(4,7).map((v,i)=>v-b[i+4]));
 const h=Math.abs(((a[7]-b[7]+500000)%1000000+1000000)%1000000-500000);
 return pos<=2500&&vel<=300&&h<=1000&&Math.abs(a[8]-b[8])<=1000&&a[9]===b[9];
}
async function run(planner,rows,threshold,wasm){
 const ds=rows.map(r=>decision(planner,r)),g=gateMetrics(rows,ds,threshold);
 let physical=0,executed=0,verified=0,wrongMotion=0;const timings=[];
 for(let i=0;i<rows.length;i++){
  const r=rows[i],d=ds[i];if(!d.legs||d.confidence<threshold)continue;
  const {instance}=await WebAssembly.instantiate(wasm,{});
  const auth=new FlightAuthority(instance),m=new MissionController(auth);m.pause(true);
  let t=performance.now(),p=m.preview({kind:"controls",legs:d.legs});timings.push(d.ms+performance.now()-t);
  assert.equal(auth.pose().digest,p.start.digest);
  let reference=null;
  if(r.expectation==="execute")reference=m.preview({kind:"controls",legs:decodeLegs(r.actions,r.kind)});
  // Recreate identical preview after reference (which superseded it).
  p=m.preview({kind:"controls",legs:d.legs});
  const done=m.commit(p.id);for(let n=0;n<p.ticks;n++)m.advance();
  const receipt=await done;executed++;verified+=Number(receipt.status==="completed");
  const matches=reference&&closePose(p.endFields,reference.endFields)&&d.legs.at(-1).mood===reference.spec.legs.at(-1).mood;
  if(matches)physical++;else if(p.ticks>0)wrongMotion++;
 }
 timings.sort((a,b)=>a-b);
 return {...g,executed,verified,physicalIntentAttained:physical,physicalIntentRate:physical/Math.max(1,g.executable),potentialWrongMotionIfConfirmed:wrongMotion,previewAndParseP95Ms:timings[Math.floor(.95*Math.max(0,timings.length-1))]??null,confirmationRequiredForEveryPreview:true};
}
const args=process.argv.slice(2);
const [mode,wasmPath,modelPath,...rest]=args;
const wasm=fs.readFileSync(wasmPath),bytes=fs.readFileSync(modelPath);
const planner=new SubwordPlanner(Uint8Array.from(bytes).buffer);
let rows,calibration=null,threshold=0,provenance,fixtureSha;
if(mode==="synthetic"){
 const raw=fs.readFileSync(rest[0]);rows=syntheticRows(JSON.parse(raw));fixtureSha=hash(raw);provenance="synthetic-development"; // no calibration or human claim
}else if(mode==="sealed"){
 const cal=readSealed(rest[0],rest[1]),test=readSealed(rest[2],rest[3]);requireSealed(cal,test);rows=test.rows;fixtureSha=test.sha256;provenance="custodian-attested-independent-human";
 calibration=thresholdFor(cal.rows,cal.rows.map(r=>decision(planner,r)));
 if(!calibration)throw Error("calibration failed; do not evaluate sealed test or promote");
 threshold=calibration.threshold;
}else throw Error("mode must be synthetic or sealed");
const results={subword:await run(planner,rows,threshold,wasm)};
if(mode==="synthetic"&&rest[1]){
 const previous=new AtomPlanner(JSON.parse(fs.readFileSync(rest[1],"utf8")));
 results.v51=await run(previous,rows,0,wasm);
}
// Oracle atoms are separately annotated by custodian, never derived from test labels.
if(mode==="sealed"&&rows.every(r=>Array.isArray(r.oracleAtoms))){
 const oracle={predict:prompt=>{const r=rows.find(x=>x.prompt===prompt),m=new Map(r.oracleAtoms.map(a=>[a.text,a.id]));return composeTyped(prompt,text=>{const id=m.get(text);if(!Number.isInteger(id)||id<0||id>=21)throw Error("missing oracle atom");return {id,confidence:1}})}};
 results.oracleGrammar=await run(oracle,rows,0,wasm);
}
console.log(JSON.stringify({schema:"warpfield.v6.intent-eval.v1",provenance,fixtureSha256:fixtureSha,modelSha256:hash(bytes),wasmSha256:hash(wasm),calibration,results,qualification:"Isolated simulated execution, not actual user confirmation; annotated command outcome tolerance, not human-intent guarantee. Unsupported languages count as nonexecution. Human provenance attested by external custodian, not independently established by this script."},null,2));
