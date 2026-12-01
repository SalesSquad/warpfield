// V5.1 owns its neural atom weights; grammar is explicit, never described as learned.
import {features,parse} from "./runtime.mjs";
const OFF=[262,265,268,271,274,276],CARD=[3,3,3,3,2,4];
const CLASSES=CARD.flatMap((n,i)=>Array.from({length:n},(_,j)=>[i,j])).concat([[6,0],[6,1],[6,2]]);
const norm=s=>s.toLowerCase().trim().replace(/^[ .?!:;,]+|[ .?!:;,]+$/gu,"").replace(/\s+/gu," ").trim();
function stripFrame(s){return norm(norm(s).replace(/^(?:please |i want to |could the ship |pilot request:\s*|set a course:\s*|for the next leg,\s*|lennä:\s*|ole hyvä:\s*|haluan että |ohjauspyyntö:\s*|voisimmeko lentää näin:\s*|seuraavalla osuudella:\s*|flyg:\s*|jag vill:\s*|pilotens begäran:\s*|välj kurs:\s*|kan skeppet |under nästa etapp:\s*)/u,""))}
function scopes(text){
 text=stripFrame(text);
 if(/(?:^|[^\p{L}\p{N}_])(?:at the same time|undecided|yhtä aikaa|en tiedä|samtidigt|osäkert)(?![\p{L}\p{N}_])/u.test(text))return ["abstain",[]];
 text=text.replace(/([^,;]+?)\s*—\s*(?:actually|sittenkin|nej)\s*,?\s*/gu,"");
 text=text.replace(/(?:change that:\s*instead of|i changed my mind:\s*not|muutin mieltäni:\s*älä|jag ångrade mig:\s*inte)\s*[^,;]+[,;]\s*/gu,"");
 text=text.replace(/(?:korjaus:\s*ei|ändra:\s*inte)\s*[^,;]+?\s+(?:vaan|utan)\s+/gu,"");
 const phrases=[];
 for(let p of text.split(/[,;]/u)){
  p=norm(p).replace(/^(?:vaan |instead |actually |sittenkin |nej |first |then |ensin |sitten |först |sedan )/u,"").replace(/\s+istället$/u,"");
  if(!p||/^(?:do not |avoid |älä |vältä:\s*|inte |undvik:\s*)/u.test(p))continue;
  phrases.push(p);
 }
 return ["normal",phrases];
}
function tensor(t,shape){
 if(!t||JSON.stringify(t.shape)!==JSON.stringify(shape))throw Error("atom tensor shape");
 const n=shape.reduce((a,b)=>a*b,1),b=atob(t.data);
 if(b.length!==n*4)throw Error("atom tensor size");
 const bytes=new Uint8Array(b.length);for(let i=0;i<b.length;i++)bytes[i]=b.charCodeAt(i);
 const v=new DataView(bytes.buffer),out=new Float32Array(n);
 for(let i=0;i<n;i++){out[i]=v.getFloat32(i*4,true);if(!Number.isFinite(out[i]))throw Error("nonfinite atom")}
 return out;
}
function dense(x,w,b,relu){const y=new Float32Array(b.length);for(let j=0;j<b.length;j++){let v=b[j];for(let i=0;i<x.length;i++)v+=x[i]*w[j*x.length+i];y[j]=relu?Math.max(0,v):v}return y}
export class AtomPlanner {
 constructor(a){
  if(a?.schema!=="warpfield.v5.own-atom-planner.v1"||a.featureDim!==1024||a.width!==128||JSON.stringify(a.classes)!==JSON.stringify(CLASSES)||!Number.isFinite(a.threshold)||a.threshold<0||a.threshold>1)throw Error("atom artifact");
  this.threshold=a.threshold;const shapes={"encoder.e1.weight":[192,1024],"encoder.e1.bias":[192],"encoder.e2.weight":[128,192],"encoder.e2.bias":[128],"classifier.weight":[CLASSES.length,128],"classifier.bias":[CLASSES.length]};
  this.p=Object.fromEntries(Object.entries(shapes).map(([k,s])=>[k,tensor(a.params[k],s)]));
 }
 classify(text){const p=this.p,z=dense(dense(dense(features(text),p["encoder.e1.weight"],p["encoder.e1.bias"],true),p["encoder.e2.weight"],p["encoder.e2.bias"],true),p["classifier.weight"],p["classifier.bias"],false);let i=0;for(let j=1;j<z.length;j++)if(z[j]>z[i])i=j;const confidence=1/z.reduce((s,v)=>s+Math.exp(v-z[i]),0);return {id:confidence<this.threshold?CLASSES.length-1:i,confidence}}
 predict(prompt){return composeTyped(prompt,text=>this.classify(text))}
}

export function composeTyped(prompt,classify){
  const input=parse(prompt);if(input.kind==="log")return {schema:"warpfield.v5.plan.v1",kind:"log",actions:[280+input.count],count:input.count,backend:"grounded-copy"};
  const text=prompt.match(/^(NAV|MISSION) (en|fi|sv) state=([0-3](?:,[0-3]){5}) (.*)$/u)[4];
  const parts=input.kind==="mission"?text.split(";"):[text];
  if(input.kind==="mission"&&parts.length!==2)throw Error("mission arity");
  const actions=input.kind==="mission"?[291]:[],confidence=[];
  for(const part of parts){
   const [mode,phrases]=scopes(part);let vals=[1,1,...input.prior.slice(2)],abstain=mode==="abstain";
   if(!abstain)for(const text of phrases){const c=classify(text);confidence.push(c.confidence);const [axis,value]=CLASSES[c.id];if(axis===6){if(value===2){abstain=true;break}vals=input.prior.slice();if(value===1)vals[0]=2-vals[0]}else vals[axis]=value}
   if(abstain)vals=[1,1,...input.prior.slice(2)];
   actions.push(260+Number(abstain),...vals.map((v,i)=>OFF[i]+v));
  }
  return {schema:"warpfield.v5.plan.v1",kind:input.kind,actions,confidence,backend:"own-neural-composition"};
}
