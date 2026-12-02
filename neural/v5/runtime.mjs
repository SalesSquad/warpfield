// Standalone browser-compatible V5 neural planner. No external model or network.
// Exact layout exported by train_v5.py. Typed execution is kept separate.
const DIM=1024,CHUNKS=16,META=5,STATE=22,H=128;
export const CARD=[2,3,3,3,3,2,4,2,3,3,3,3,2,4];
const OFF=[260,262,265,268,271,274,276,260,262,265,268,271,274,276];
const encoder=new TextEncoder();
const hash=text=>{let h=2166136261;for(const b of encoder.encode(text))h=Math.imul(h^b,16777619)>>>0;return h};
export function features(text){
 text=Array.from(text.toLowerCase().trim().replace(/\s+/gu," ")).slice(0,512).join("");
 const x=new Float32Array(DIM);
 const add=(s,v=1)=>{const h=hash(s);x[h%DIM]+=(h>>>31)===0?v:-v};
 for(const w0 of text.match(/[\p{L}\p{N}]+/gu)??[]){
  const w=Array.from("^"+w0+"$");
  for(const n of [2,3,4,5])for(let i=0;i+n<=w.length;i++)add(w.slice(i,i+n).join(""));
  add("W:"+w0,2);
 }
 const w=text?text.split(" "):[];
 for(let i=1;i<w.length;i++)add("B:"+w[i-1]+" "+w[i]);
 const n=Math.sqrt(x.reduce((s,v)=>s+v*v,0));if(n)for(let i=0;i<x.length;i++)x[i]/=n;
 return x;
}
export function parse(prompt){
 if(typeof prompt!=="string")throw Error("typed prompt required");
 if(/^(LOG |LOKI:|LOGG:)/u.test(prompt)){
  const i=prompt.indexOf(":");if(i<0)throw Error("invalid trace");
  const t=prompt.slice(i+1).trim(),count=t==="-"?0:t.split(", ").length;
  if(count<0||count>8)throw Error("trace count bound");return {kind:"log",count};
 }
 const m=prompt.match(/^(NAV|MISSION) (en|fi|sv) state=([0-3](?:,[0-3]){5}) (.*)$/u);
 if(!m)throw Error("invalid typed input");
 const [,kind,lang,raw,text]=m,prior=raw.split(",").map(Number),card=[3,3,3,3,2,4];
 if(prior.some((v,i)=>v>=card[i])||Array.from(text).length>512)throw Error("invalid input state or length");
 let delim=0,leg=0;const chunks=[],meta=[];
 for(let s of text.split(/([,;—])/u)){
  if([",",";","—"].includes(s)){delim={",":1,";":2,"—":3}[s];leg=Math.min(1,leg+Number(s===";"));continue}
  s=s.trim().toLowerCase().replace(/\s+/gu," ");if(!s)continue;
  chunks.push(s);meta.push([...Array.from({length:4},(_,i)=>Number(delim===i)),leg]);
 }
 if(!chunks.length||chunks.length>CHUNKS)throw Error("chunk bound");
 const state=prior.flatMap((v,i)=>Array.from({length:card[i]},(_,j)=>Number(j===v)));
 state.push(Number(kind==="MISSION"),...["en","fi","sv"].map(l=>Number(lang===l)));
 return {kind:kind.toLowerCase(),lang,prior,chunks,meta,state};
}
const shapes={"encoder.e1.weight":[192,DIM],"encoder.e1.bias":[192],"encoder.e2.weight":[H,192],"encoder.e2.bias":[H],"ctx.weight":[H,H*3+META],"ctx.bias":[H],"ctx2.weight":[H,H],"ctx2.bias":[H],"state.weight":[H,STATE],"state.bias":[H],"query":[14,H],"head":[14,4,2*H],"bias":[14,4]};
function tensor(t,shape){
 if(!t||JSON.stringify(t.shape)!==JSON.stringify(shape)||typeof t.data!=="string")throw Error("model tensor shape");
 const bytes=atob(t.data),n=shape.reduce((a,b)=>a*b,1);
 if(bytes.length!==n*4)throw Error("model tensor length");
 const raw=new Uint8Array(bytes.length);for(let i=0;i<raw.length;i++)raw[i]=bytes.charCodeAt(i);
 const view=new DataView(raw.buffer),out=new Float32Array(n);
 for(let i=0;i<n;i++){out[i]=view.getFloat32(i*4,true);if(!Number.isFinite(out[i]))throw Error("nonfinite model")}
 return out;
}
function dot(a,b,offset=0){let s=0;for(let i=0;i<a.length;i++)s+=a[i]*b[offset+i];return s}
function dense(x,w,b,relu=true){const y=new Float32Array(b.length);for(let j=0;j<b.length;j++){const v=b[j]+dot(x,w,j*x.length);y[j]=relu?Math.max(0,v):v}return y}
function concat(...xs){const out=new Float32Array(xs.reduce((n,x)=>n+x.length,0));let at=0;for(const x of xs){out.set(x,at);at+=x.length}return out}
function softmax(v){const max=Math.max(...v),a=v.map(x=>Math.exp(x-max)),s=a.reduce((x,y)=>x+y,0);return a.map(x=>x/s)}
function argmax(a){let i=0;for(let j=1;j<a.length;j++)if(a[j]>a[i])i=j;return i}
export class Planner {
 constructor(artifact){
  if(artifact?.schema!=="warpfield.v5.own-planner.v1"||artifact.featureDim!==DIM||artifact.chunks!==CHUNKS||artifact.meta!==META||artifact.state!==STATE||artifact.width!==H||JSON.stringify(artifact.card)!==JSON.stringify(CARD))throw Error("unsupported planner");
  this.p=Object.fromEntries(Object.entries(shapes).map(([k,s])=>[k,tensor(artifact.params[k],s)]));
 }
 logits(input){
  if(input.kind==="log")throw Error("log uses fact copy");
  const p=this.p,z0=new Float32Array(H),enc=input.chunks.map(t=>dense(dense(features(t),p["encoder.e1.weight"],p["encoder.e1.bias"]),p["encoder.e2.weight"],p["encoder.e2.bias"]));
  const z=enc.map((v,i)=>{const h=dense(concat(enc[i-1]??z0,v,enc[i+1]??z0,input.meta[i]),p["ctx.weight"],p["ctx.bias"]);const extra=dense(h,p["ctx2.weight"],p["ctx2.bias"]);return h.map((x,j)=>Math.fround(x+extra[j]))});
  const s=dense(input.state,p["state.weight"],p["state.bias"]);
  const logits=[];
  for(let f=0;f<14;f++){
   const q=s.map((v,i)=>Math.fround(v+p.query[f*H+i]));
   const att=softmax(z.map(v=>dot(q,v)/Math.sqrt(H)));
   const summary=new Float32Array(H);for(let j=0;j<H;j++){let v=0;for(let i=0;i<z.length;i++)v+=att[i]*z[i][j];summary[j]=v}
   const x=concat(summary,s),row=[];
   for(let j=0;j<4;j++)row.push(j<CARD[f]?Math.fround(dot(x,p.head,(f*4+j)*2*H)+p.bias[f*4+j]):-1e4);
   logits.push(row);
  }
  return logits;
 }
 predict(prompt){
  const input=parse(prompt);
  if(input.kind==="log")return {schema:"warpfield.v5.plan.v1",kind:"log",actions:[280+input.count],count:input.count,backend:"grounded-copy"};
  const logits=this.logits(input),n=input.kind==="mission"?14:7,values=logits.slice(0,n).map((l,i)=>argmax(l.slice(0,CARD[i]))),confidence=logits.slice(0,n).map((l,i)=>Math.max(...softmax(l.slice(0,CARD[i]))));
  const actions=input.kind==="mission"?[291]:[],legs=[];
  for(let i=0;i<n;i+=7){
   if(values[i]===1)values.splice(i,7,1,1,1,...input.prior.slice(2));
   actions.push(...values.slice(i,i+7).map((v,j)=>v+OFF[i+j]));
   legs.push({abstain:values[i]===1,yaw:values[i+1]-1,pitch:values[i+2]-1,mood:["amber","ice","violet"][values[i+3]],speed:["slow","normal","fast"][values[i+4]],boost:Boolean(values[i+5]),seconds:[1,2,4,8][values[i+6]]});
  }
  return {schema:"warpfield.v5.plan.v1",kind:input.kind,actions,legs,confidence,backend:"own-neural",logits};
 }
}
