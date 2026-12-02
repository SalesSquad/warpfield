// Adapter for the existing Nexus gradient reducer; not a new allocator or scheduler.
// One complete, source/weights/data-bound global SGD update, blockwise to respect 8192 limit.
import fs from "node:fs";
import {createHash} from "node:crypto";
import {gunzipSync} from "node:zlib";
import {pathToFileURL} from "node:url";
const [reducerPath,weightsPath,planPath,outPath,masterPath,reportPath,...receiptPaths]=process.argv.slice(2);
if(!reportPath||receiptPaths.length<1)throw Error("usage: node fleet_reduce.mjs PINNED_REDUCER WEIGHTS PLAN OUTPUT MASTER REPORT RECEIPTS...");
const {reduceGradient}=await import(pathToFileURL(reducerPath).href);
const hash=b=>createHash("sha256").update(b).digest("hex");
const src=fs.readFileSync(weightsPath);
const obj=JSON.parse(src.toString().replace(/^export const weights = /,"").trim().replace(/;$/,""));
const a=obj.schema==="warpfield.fleet.master.v1"?obj.artifact:obj;
const oldMaster=obj.float32??null;
const master={};
const receipts=receiptPaths.map(p=>JSON.parse(fs.readFileSync(p,"utf8"))).sort((a,b)=>a.start-b.start);
const first=receipts[0],D=first.dimension;
if(receipts.some(r=>r.schema!=="warpfield.fleet.gradient.v1"||r.dimension!==D||r.total!==first.total||r.seed!==first.seed||r.weightsSha256!==hash(src)))throw Error("invalid receipt");
const raws=receipts.map(r=>{const b=gunzipSync(Buffer.from(r.gradientGzip,"base64"),{maxOutputLength:4*D});if(b.length!==4*D||hash(b)!==r.gradientSha256)throw Error("gradient bytes");return b});
const plan=JSON.parse(fs.readFileSync(planPath,"utf8"));
const manifest=plan.advice?.manifest??plan;
if(manifest.start!==0||manifest.count!==first.total||manifest.weightsSha256!==hash(src)||manifest.sourceSha!==first.sourceSha)throw Error("plan binding");
const g=[];let meanLoss=0;
for(let start=0;start<D;start+=8192){
 const n=Math.min(8192,D-start);
 const m={...manifest,dimension:n};
 const rr=receipts.map((r,j)=>({...r,gradient:Array.from({length:n},(_,i)=>raws[j].readFloatLE((start+i)*4))}));
 const v=reduceGradient(m,rr);g.push(...v.gradient);meanLoss=v.meanLoss;
}
const lr=0.025;let at=0,changed=0;
for(const name of ["e1","e2","action","d1","d2"]){
 const l=a.layers[name],raw=Buffer.from(l.weight,"base64"),size=l.input*l.output;
 if(raw.length!==size||l.bias.length!==l.output)throw Error("checkpoint shape");
 const readMaster=(key,n)=>{const b=Buffer.from(oldMaster[key],"base64");if(b.length!==n*4)throw Error("master shape");return Array.from({length:n},(_,i)=>b.readFloatLE(i*4));};
 const w=oldMaster?readMaster(name+".weight",size):Array.from(raw,q=>Math.fround((q>127?q-256:q)*l.scale));const before=w.slice();
 for(let i=0;i<size;i++)w[i]=Math.fround(w[i]-lr*g[at++]);
 const scale=w.reduce((m,v)=>Math.max(m,Math.abs(v)),0)/127 || 1;
 const b=Buffer.from(w.map(v=>Math.max(-127,Math.min(127,Math.round(v/scale)))&255));
 for(let i=0;i<size;i++)if(before[i]!==w[i])changed++;
 l.weight=b.toString("base64");l.scale=scale;
 const bias=oldMaster?readMaster(name+".bias",l.output):l.bias;
 l.bias=bias.map(v=>{const n=Math.fround(v-lr*g[at++]);if(n!==v)changed++;return n});
 const encode=v=>{const b=Buffer.alloc(v.length*4);v.forEach((x,i)=>b.writeFloatLE(x,i*4));return b.toString("base64");};
 master[name+".weight"]=encode(w);master[name+".bias"]=encode(l.bias);
}
if(at!==D)throw Error("parameter coverage");
const gradient=Buffer.alloc(4*D);g.forEach((v,i)=>gradient.writeFloatLE(v,i*4));
a.version="warpfield-neural-fleet-candidate";
const output="export const weights = "+JSON.stringify(a)+";\n";
const report={schema:"warpfield.fleet.update.v1",sourceSha:first.sourceSha,weightsSha256:first.weightsSha256,datasetSha256:first.datasetSha256,step:first.step,total:first.total,dimension:D,blocks:Math.ceil(D/8192),meanLoss,lr,parametersChangedBeforeQuantization:changed,gradientSha256:hash(gradient),outputSha256:hash(output),workers:receipts.map(r=>({worker:r.worker,backend:r.backend,start:r.start,count:r.count,gradientSha256:r.gradientSha256})),reducerSha256:hash(fs.readFileSync(reducerPath)),qualification:"Caller authenticates source and receipts; no scheduler or unattended dispatch. Quantized candidate requires independent evaluation before promotion."};
const full=JSON.stringify({schema:"warpfield.fleet.master.v1",step:first.step+1,sourceWeightsSha256:first.weightsSha256,artifact:a,float32:master})+"\n";
report.masterSha256=hash(full);report.planSha256=hash(fs.readFileSync(planPath));
fs.writeFileSync(outPath,output);fs.writeFileSync(masterPath,full);fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+"\n");console.log(JSON.stringify(report,null,2));
