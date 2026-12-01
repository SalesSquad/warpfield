// Adapter for the existing Nexus gradient reducer; not a new allocator or scheduler.
// One complete, source/weights/data-bound global SGD update, blockwise to respect 8192 limit.
import fs from "node:fs";
import {createHash} from "node:crypto";
import {gunzipSync} from "node:zlib";
import {pathToFileURL} from "node:url";
const [reducerPath,weightsPath,outPath,reportPath,...receiptPaths]=process.argv.slice(2);
if(!reducerPath||receiptPaths.length<1)throw Error("usage: node fleet_reduce.mjs PINNED_REDUCER WEIGHTS OUTPUT REPORT RECEIPTS...");
const {reduceGradient}=await import(pathToFileURL(reducerPath).href);
const hash=b=>createHash("sha256").update(b).digest("hex");
const src=fs.readFileSync(weightsPath);
const a=JSON.parse(src.toString().replace(/^export const weights = /,"").trim().replace(/;$/,""));
const receipts=receiptPaths.map(p=>JSON.parse(fs.readFileSync(p,"utf8"))).sort((a,b)=>a.start-b.start);
const first=receipts[0],D=first.dimension;
if(receipts.some(r=>r.schema!=="warpfield.fleet.gradient.v1"||r.dimension!==D||r.total!==first.total||r.seed!==first.seed||r.weightsSha256!==hash(src)))throw Error("invalid receipt");
const raws=receipts.map(r=>{const b=gunzipSync(Buffer.from(r.gradientGzip,"base64"),{maxOutputLength:4*D});if(b.length!==4*D||hash(b)!==r.gradientSha256)throw Error("gradient bytes");return b});
const manifest={schema:"nexus.gradient-round/v1",work:first.work,sourceSha:first.sourceSha,datasetSha256:first.datasetSha256,weightsSha256:first.weightsSha256,step:first.step,start:0,count:first.total,dimension:0,shards:receipts.map(r=>({id:r.id,worker:r.worker,start:r.start,count:r.count}))};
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
 const w=Array.from(raw,q=>Math.fround((q>127?q-256:q)*l.scale));const before=w.slice();
 for(let i=0;i<size;i++)w[i]=Math.fround(w[i]-lr*g[at++]);
 const scale=w.reduce((m,v)=>Math.max(m,Math.abs(v)),0)/127 || 1;
 const b=Buffer.from(w.map(v=>Math.max(-127,Math.min(127,Math.round(v/scale)))&255));
 for(let i=0;i<size;i++)if(before[i]!==w[i])changed++;
 l.weight=b.toString("base64");l.scale=scale;
 l.bias=l.bias.map(v=>{const n=Math.fround(v-lr*g[at++]);if(n!==v)changed++;return n});
}
if(at!==D)throw Error("parameter coverage");
const gradient=Buffer.alloc(4*D);g.forEach((v,i)=>gradient.writeFloatLE(v,i*4));
a.version="warpfield-neural-fleet-candidate";
const output="export const weights = "+JSON.stringify(a)+";\n";
const report={schema:"warpfield.fleet.update.v1",sourceSha:first.sourceSha,weightsSha256:first.weightsSha256,datasetSha256:first.datasetSha256,step:first.step,total:first.total,dimension:D,blocks:Math.ceil(D/8192),meanLoss,lr,parametersChangedBeforeQuantization:changed,gradientSha256:hash(gradient),outputSha256:hash(output),workers:receipts.map(r=>({worker:r.worker,backend:r.backend,start:r.start,count:r.count,gradientSha256:r.gradientSha256})),reducerSha256:hash(fs.readFileSync(reducerPath)),qualification:"Caller authenticates source and receipts; no scheduler or unattended dispatch. Quantized candidate requires independent evaluation before promotion."};
fs.writeFileSync(outPath,output);fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+"\n");console.log(JSON.stringify(report,null,2));
