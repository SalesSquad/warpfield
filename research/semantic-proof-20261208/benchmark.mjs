import {readFileSync,writeFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {encode,navFeatures,guardedIntent} from "../../src/lib/neural/runtime.ts";
const root=new URL("./",import.meta.url),file=n=>new URL(n,root).pathname;
const cohorts=JSON.parse(readFileSync(file("cohorts.json")));
const exe=process.argv[2],out=process.argv[3];
const hash=x=>createHash("sha256").update(x).digest("hex");
function predictions(rows,floor,gap){
 const t=performance.now();
 const r=spawnSync(exe,[file("dictionary.tsv"),String(floor),String(gap)],{input:rows.map(r=>r.text).join("\n")+"\n",encoding:"utf8",maxBuffer:4*1024*1024});
 if(r.status!==0)throw Error(r.stderr||"compiler failure");
 const lines=r.stdout.trimEnd().split("\n");
 if(lines.length!==rows.length)throw Error("row count");
 return {values:lines.map(l=>l==="-"?null:[...l.split("\t")[0]].map(Number)),ms:performance.now()-t};
}
function baseline(rows){
 return rows.map(r=>{
  const {logits}=encode(navFeatures(r.text,0,4));const guard=guardedIntent(r.text,logits);
  const raw=Array.from({length:4},(_,i)=>{const a=Array.from(logits.slice(i*3,i*3+3));return a.indexOf(Math.max(...a));});
  return {raw,guard:guard.targets};
 });
}
const equal=(a,b,n)=>a?.slice(0,n).every((v,i)=>v===b[i])??false;
function measure(rows,p,b){
 let accepted=0,correct=0,guardCorrect=0,rawCorrect=0,allCorrect=0,guardAll=0,rawAll=0,unsafeOverrides=0,rescued=0,hybridCorrect=0,pairs=0,pairExact=0,axisLocal=0;
 for(let i=0;i<rows.length;i++){
  const y=rows[i].target,q=p[i];if(!y)continue;
  const g=equal(b[i].guard,y,3),r=equal(b[i].raw,y,3);
  guardAll+=Number(g);rawAll+=Number(r);
  if(q){accepted++;const c=equal(q,y,3);correct+=Number(c);allCorrect+=Number(equal(q,y,4));guardCorrect+=Number(g);rawCorrect+=Number(r);unsafeOverrides+=Number(g&&!c);rescued+=Number(!g&&c);hybridCorrect+=Number(c);}
  else hybridCorrect+=Number(g);
  if(i%2===1&&p[i-1]&&q){pairs++;const prior=p[i-1],axis=rows[i].axis;axisLocal+=Number(q.every((v,k)=>k===axis?v!==prior[k]:v===prior[k]));pairExact+=Number(equal(q,y,4)&&equal(prior,rows[i-1].target,4));}
 }
 return {rows:rows.length,accepted,correct,allCorrect,guardCorrect,rawCorrect,guardAll,rawAll,hybridCorrect,unsafeOverrides,rescued,pairs,pairExact,axisLocal};
}
const devBase=baseline(cohorts.development);
const attempts=[];
for(const floor of [350,450,550,650])for(const gap of [80,160,250]){
 const p=predictions(cohorts.development,floor,gap),m=measure(cohorts.development,p.values,devBase);
 attempts.push({floor,gap,...m,ms:p.ms});
}
// Select on development only. Prefer >=95% selective four-axis accuracy,
// zero guard-correct regressions, then coverage. If no qualifying candidate,
// retain a conservative diagnostic choice and explicitly mark no qualification.
const eligible=attempts.filter(x=>x.accepted>=8&&x.allCorrect/x.accepted>=.95&&x.unsafeOverrides===0).sort((a,b)=>b.accepted-a.accepted||b.floor-a.floor||b.gap-a.gap);
const selected=eligible[0]??[...attempts].filter(x=>x.accepted>0).sort((a,b)=>b.allCorrect/b.accepted-a.allCorrect/a.accepted||a.unsafeOverrides-b.unsafeOverrides||b.accepted-a.accepted)[0];
if(!selected)throw Error("no candidate");
const fin=predictions(cohorts.final,selected.floor,selected.gap);
const results=measure(cohorts.final,fin.values,baseline(cohorts.final));
const invalid=predictions(cohorts.invalid,selected.floor,selected.gap);
const invalidAccepted=invalid.values.filter(Boolean).length;
const qualified=eligible.length>0&&results.accepted>=8&&results.allCorrect/results.accepted>=.95&&results.unsafeOverrides===0&&invalidAccepted===0&&results.rescued>0;
const report={schema:"warpfield.semantic-proof-research/v1",sourceSha:process.env.WARP_SOURCE_SHA,dictionarySha256:hash(readFileSync(file("dictionary.tsv"))),cohortSha256:hash(readFileSync(file("cohorts.json"))),dictionarySize:readFileSync(file("dictionary.tsv"),"utf8").trim().split("\n").length,attempts,selected,developmentQualified:eligible.length>0,final:{...results,ms:fin.ms},invalid:{rows:cohorts.invalid.length,accepted:invalidAccepted},eligibleForFurtherResearch:qualified,promoted:false,scope:"Synthetic four comma-delimited clauses with bounded frame, four-axis character-ngram dictionary matching, proof checks structural uniqueness under this dictionary; not general natural language semantic truth or production steering. All accepted outputs were checked by separate exhaustive verifier; incumbent actual guard uses three axes."};
writeFileSync(out,JSON.stringify(report,null,2)+"\n");
console.log(JSON.stringify({selected,developmentQualified:report.developmentQualified,final:report.final,invalid:report.invalid,eligibleForFurtherResearch:qualified},null,2));
