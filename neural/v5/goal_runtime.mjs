// Reusable browser-safe V5 goal selector. Source-compatible with the real WASM
// campaign. All positions, velocities, angles and actions use the existing ABI.
const TAU=2*Math.PI;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const norm=a=>Math.hypot(...a);
const sub=(a,b)=>a.map((v,i)=>v-b[i]);
const angle=x=>((x+500000)%1000000+1000000)%1000000-500000;
export const VARIANTS=[{id:"v3-teacher",original:true}];
for(const turn of [.18,.55,1])for(const gain of [.065,.3])for(const power of [1,3])VARIANTS.push({id:"t"+turn+"-g"+gain+"-p"+power,turn,gain,power});
function finite3(a){return Array.isArray(a)&&a.length===3&&a.every(Number.isFinite)}
function validate(s,target){
 if(!s||!finite3(s.p)||!finite3(s.v)||!finite3(target)||!Number.isFinite(s.h)||!Number.isFinite(s.pitch)||Math.abs(s.pitch)>250000)throw Error("invalid goal state");
}
function basis(s){const h=s.h*TAU/1e6,p=s.pitch*TAU/1e6;return [[Math.cos(h),0,Math.sin(h)],[-Math.sin(h)*Math.sin(p),Math.cos(p),Math.cos(h)*Math.sin(p)],[Math.sin(h)*Math.cos(p),Math.sin(p),-Math.cos(h)*Math.cos(p)]]}
export function goalFeatures(s,target){
 validate(s,target);
 const delta=sub(target,s.p),d=norm(delta),u=delta.map(v=>v/Math.max(1,d)),axes=basis(s),p=s.pitch*TAU/1e6;
 return [...axes.map(a=>dot(u,a)),Math.log1p(d/1024)/8,...axes.map(a=>dot(s.v,a)/8192),Math.sin(p),Math.cos(p),Math.min(1,d/100000),norm(s.v)/8192,Math.min(1,d/5000)];
}
export function goalControl(index,s,target){
 validate(s,target);
 if(!Number.isSafeInteger(index)||index<0||index>=VARIANTS.length)throw Error("invalid controller");
 const v=VARIANTS[index],d=sub(target,s.p),dist=norm(d);
 if(dist<=1800)return [0,0,0];
 const yaw=angle(Math.atan2(d[0],-d[2])*1e6/TAU-s.h);
 const pitch=Math.atan2(d[1],Math.hypot(d[0],d[2]))*1e6/TAU-s.pitch;
 if(v.original){const alignment=clamp(dot(basis(s)[2],d)/Math.max(1,dist),0,1);return [clamp(Math.round(yaw*.18),-4096,4096)/4096,clamp(Math.round(pitch*.18),-4096,4096)/4096,clamp(Math.round(dist*.065*alignment**3),0,8192)/8192]}
 const dy=clamp(Math.round(yaw*v.turn),-4096,4096),dp=clamp(Math.round(pitch*v.turn),-4096,4096);
 const next={...s,h:s.h+dy,pitch:clamp(s.pitch+dp,-250000,250000)};
 const align=clamp(dot(basis(next)[2],d)/Math.max(dist,1),0,1),braking=Math.sqrt(2*650*Math.max(0,dist-1700));
 return [dy/4096,dp/4096,Math.min(8192,v.gain*dist,braking)*align**v.power/8192];
}
function readTensor(a,shape){
 if(!a||JSON.stringify(a.shape)!==JSON.stringify(shape)||typeof a.data!=="string")throw Error("selector tensor shape");
 const bytes=atob(a.data),n=shape.reduce((x,y)=>x*y,1);if(bytes.length!==n*4)throw Error("selector tensor length");
 const raw=new Uint8Array(bytes.length);for(let i=0;i<raw.length;i++)raw[i]=bytes.charCodeAt(i);
 const view=new DataView(raw.buffer),out=new Float32Array(n);for(let i=0;i<n;i++){out[i]=view.getFloat32(i*4,true);if(!Number.isFinite(out[i]))throw Error("nonfinite selector")}
 return out;
}
export class GoalSelector{
 constructor(a){
  if(a?.schema!=="warpfield.v5.spatial.selector.v1"||!Array.isArray(a.variants)||a.variants.length!==VARIANTS.length||a.variants.some((v,i)=>Object.keys(VARIANTS[i]).some(k=>v[k]!==VARIANTS[i][k])))throw Error("selector artifact");
  if(!Number.isSafeInteger(a.staticIndex)||a.staticIndex<0||a.staticIndex>=VARIANTS.length)throw Error("static index");
  this.staticIndex=a.staticIndex;this.wasmSha256=a.wasmSha256;
  const shapes=[[12,64],[64],[64,64],[64],[64,VARIANTS.length],[VARIANTS.length]];
  this.layers=["w1","b1","w2","b2","w3","b3"].map((n,i)=>({shape:shapes[i],v:readTensor(a.selector[n],shapes[i])}));
 }
 predict(x){
  if(!Array.isArray(x)||x.length!==12||!x.every(Number.isFinite))throw Error("selector input");
  let z=x;
  for(let k=0;k<6;k+=2){const w=this.layers[k],b=this.layers[k+1],n=w.shape[0],m=w.shape[1],y=new Float32Array(m);for(let j=0;j<m;j++){let v=b.v[j];for(let i=0;i<n;i++)v+=z[i]*w.v[i*m+j];y[j]=k<4?Math.max(0,v):v}z=y}
  return z;
 }
 selectFeatures(x){const q=this.predict(x);let chosen=0;for(let j=1;j<q.length;j++)if(q[j]<q[chosen])chosen=j;return chosen}
 select(s,target){return this.selectFeatures(goalFeatures(s,target))}
 action(index,s,target){return goalControl(index,s,target)}
}
