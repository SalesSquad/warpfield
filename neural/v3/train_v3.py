"""Warpfield V3: portable causal Transformer, full-model training on MLX or PyTorch.
Full FP32 master + AdamW moments, deterministic per-step batches, source-bound
checkpoint, wall-clock cap. No network model/provider calls. Cloud storage optional.
"""
import argparse, hashlib, io, json, math, os, platform, shlex, subprocess, sys, time
from pathlib import Path
import numpy as np
from corpus_v3 import VOCAB,CONTEXT,FIELDS,COUNT,LEGS,BOS,SEP,EOS,batch,fixture,encode
HERE=Path(__file__).resolve().parent
def init(config,seed):
 d=config["width"];rng=np.random.default_rng(seed);f=config["ff"];c=config["context"]
 out={}
 def mat(k,shape,scale=.02):out[k]=(rng.standard_normal(shape,dtype=np.float32)*scale).astype(np.float32)
 mat("tok",(VOCAB,d));mat("pos",(c,d))
 for i in range(config["layers"]):
  p=f"b{i}."
  out[p+"n1"]=np.ones(d,np.float32);out[p+"n2"]=np.ones(d,np.float32)
  mat(p+"qkv",(3*d,d));mat(p+"proj",(d,d),.02/math.sqrt(2*config["layers"]))
  mat(p+"up",(f,d));mat(p+"down",(d,f),.02/math.sqrt(2*config["layers"]))
 out["norm"]=np.ones(d,np.float32)
 return out
def store(a,raw,step,kind="checkpoint"):
 if a.store=="local":
  dest=Path(a.out);dest.mkdir(parents=True,exist_ok=True)
  sha=hashlib.sha256(raw).hexdigest();path=dest/f"{kind}-{step:07d}-{sha}.{'npz' if kind=='checkpoint' else 'json'}"
  temp=path.with_suffix(".tmp");temp.write_bytes(raw);os.replace(temp,path)
  return {"key":str(path),"sha256":sha,"bytes":len(raw),"readbackVerified":hashlib.sha256(path.read_bytes()).hexdigest()==sha}
 args=shlex.split(a.storage_python)+[str(HERE/"storage_v3.py"),"put","--lane",a.lane,"--step",str(step),"--kind",kind]
 r=subprocess.run(args,input=raw,capture_output=True,timeout=1800,check=True)
 result=json.loads(r.stdout);assert result["readbackVerified"] and result["sha256"]==hashlib.sha256(raw).hexdigest()
 return result
def load(a):
 if not a.resume:return None
 if a.store=="local":raw=Path(a.resume).read_bytes()
 else:
  args=shlex.split(a.storage_python)+[str(HERE/"storage_v3.py"),"get","--key",a.resume,"--sha",a.resume_sha]
  raw=subprocess.run(args,capture_output=True,check=True,timeout=1800).stdout
 assert hashlib.sha256(raw).hexdigest()==a.resume_sha
 with np.load(io.BytesIO(raw),allow_pickle=False) as z:
  meta=json.loads(bytes(z["meta"]).decode());p={k[2:]:z[k].copy() for k in z.files if k.startswith("p/")};m={k[2:]:z[k].copy() for k in z.files if k.startswith("m/")};v={k[2:]:z[k].copy() for k in z.files if k.startswith("v/")}
 return meta,p,m,v
def checkpoint(a,config,step,backend,metrics):
 p,m,v=backend.snapshot()
 meta={"schema":"warpfield.transformer.checkpoint.v1","sourceSha":a.source_sha,"config":config,"seed":a.seed,"batch":a.batch,"steps":a.steps,"step":step,"lr":a.lr,"backend":a.backend,"metrics":metrics,"parameterCount":sum(x.size for x in p.values())}
 f=io.BytesIO();np.savez(f,meta=np.frombuffer(json.dumps(meta,sort_keys=True).encode(),dtype=np.uint8),**{"p/"+k:x for k,x in p.items()},**{"m/"+k:x for k,x in m.items()},**{"v/"+k:x for k,x in v.items()})
 return store(a,f.getvalue(),step)
class MLX:
 def __init__(self,c,p,m,v,device,precision):
  import mlx.core as mx
  self.mx=mx;self.c=c;mx.set_default_device(mx.gpu if device=="mlx-gpu" else mx.cpu)
  self.dtype=mx.bfloat16 if precision=="bf16" else mx.float32
  self.p={k:mx.array(x) for k,x in p.items()};self.m={k:mx.array(x) for k,x in m.items()};self.v={k:mx.array(x) for k,x in v.items()}
  def loss(p,x,y,w):
   logits=self.forward(p,x)
   z=logits.astype(mx.float32)
   ce=mx.logsumexp(z,axis=-1)-mx.take_along_axis(z,y[:,:,None],axis=-1)[:,:,0]
   return (ce*w).sum()/mx.maximum(w.sum(),1)
  self.vg=mx.value_and_grad(loss)
  mx.eval(self.p,self.m,self.v)
 def forward(self,p,x):
  mx=self.mx;c=self.c;d=c["width"];heads=c["heads"];b,t=x.shape;h=d//heads
  w=lambda k:p[k].astype(self.dtype)
  def norm(z,key):
   zf=z.astype(mx.float32);return (zf*mx.rsqrt(mx.mean(zf*zf,axis=-1,keepdims=True)+1e-5)*p[key]).astype(self.dtype)
  z=w("tok")[x]+w("pos")[:t]
  for i in range(c["layers"]):
   k=f"b{i}.";qkv=norm(z,k+"n1")@w(k+"qkv").T
   q,k0,v=mx.split(qkv,3,axis=-1)
   q=q.reshape(b,t,heads,h).transpose(0,2,1,3);k0=k0.reshape(b,t,heads,h).transpose(0,2,1,3);v=v.reshape(b,t,heads,h).transpose(0,2,1,3)
   att=mx.fast.scaled_dot_product_attention(q,k0,v,scale=h**-.5,mask="causal").transpose(0,2,1,3).reshape(b,t,d)
   z=z+att@w(k+"proj").T
   up=norm(z,k+"n2")@w(k+"up").T
   z=z+(up*mx.sigmoid(1.702*up))@w(k+"down").T
  return norm(z,"norm")@w("tok").T
 def step(self,x,y,w,step,lr):
  mx=self.mx;loss,g=self.vg(self.p,mx.array(x),mx.array(y),mx.array(w));mx.eval(loss,g)
  # Clip the full-model gradient and retain FP32 moments.
  n=mx.sqrt(sum(mx.sum(a.astype(mx.float32)**2) for a in g.values()));mx.eval(n)
  clip=min(1.,1./max(float(n.item()),1e-12))
  for k in self.p:
   gk=g[k].astype(mx.float32)*clip;self.m[k]=.9*self.m[k]+.1*gk;self.v[k]=.95*self.v[k]+.05*gk*gk
   update=(self.m[k]/(1-.9**step))/(mx.sqrt(self.v[k]/(1-.95**step))+1e-8)
   self.p[k]=self.p[k]-lr*(update+(.01*self.p[k] if self.p[k].ndim>1 else 0))
  mx.eval(self.p,self.m,self.v)
  return float(loss.item()),float(n.item())
 def predict(self,x):
  mx=self.mx;z=self.forward(self.p,mx.array(x)).astype(mx.float32);mx.eval(z);return np.array(z)
 def snapshot(self):return tuple({k:np.array(x).astype(np.float32) for k,x in d.items()} for d in (self.p,self.m,self.v))
class Torch:
 def __init__(self,c,p,m,v,device,precision,threads):
  import torch
  self.t=torch;self.c=c;self.device=torch.device("cuda" if device=="torch-cuda" else "cpu")
  torch.set_num_threads(threads)
  self.dtype=torch.bfloat16 if precision=="bf16" else torch.float32
  self.p={k:torch.tensor(x,device=self.device,requires_grad=True) for k,x in p.items()};self.m={k:torch.tensor(x,device=self.device) for k,x in m.items()};self.v={k:torch.tensor(x,device=self.device) for k,x in v.items()}
 def forward(self,p,x):
  t=self.t;c=self.c;d=c["width"];heads=c["heads"];b,n=x.shape;h=d//heads;w=lambda k:p[k].to(self.dtype)
  def norm(z,key):
   a=z.float();return (a*t.rsqrt((a*a).mean(-1,keepdim=True)+1e-5)*p[key]).to(self.dtype)
  z=w("tok")[x]+w("pos")[:n]
  for i in range(c["layers"]):
   k=f"b{i}.";q,k0,v=(norm(z,k+"n1")@w(k+"qkv").T).chunk(3,dim=-1)
   q=q.reshape(b,n,heads,h).transpose(1,2);k0=k0.reshape(b,n,heads,h).transpose(1,2);v=v.reshape(b,n,heads,h).transpose(1,2)
   att=t.nn.functional.scaled_dot_product_attention(q,k0,v,is_causal=True).transpose(1,2).reshape(b,n,d)
   z=z+att@w(k+"proj").T
   up=norm(z,k+"n2")@w(k+"up").T;z=z+(up*t.sigmoid(1.702*up))@w(k+"down").T
  return norm(z,"norm")@w("tok").T
 def step(self,x,y,w,step,lr):
  t=self.t;x=t.as_tensor(x,device=self.device,dtype=t.long);y=t.as_tensor(y,device=self.device,dtype=t.long);w=t.as_tensor(w,device=self.device)
  z=self.forward(self.p,x).float();ce=t.logsumexp(z,dim=-1)-z.gather(-1,y[:,:,None]).squeeze(-1)
  loss=(ce*w).sum()/w.sum().clamp_min(1);loss.backward()
  with t.no_grad():
   n=t.sqrt(sum((p.grad.float()**2).sum() for p in self.p.values())).item();clip=min(1.,1./max(n,1e-12))
   for k,p in self.p.items():
    g=p.grad.float()*clip;self.m[k].mul_(.9).add_(g,alpha=.1);self.v[k].mul_(.95).addcmul_(g,g,value=.05)
    u=(self.m[k]/(1-.9**step))/((self.v[k]/(1-.95**step)).sqrt()+1e-8)
    if p.ndim>1:u=u+.01*p
    p.add_(u,alpha=-lr);p.grad=None
  return float(loss.item()),float(n)
 def predict(self,x):
  with self.t.no_grad():return self.forward(self.p,self.t.as_tensor(x,device=self.device,dtype=self.t.long)).float().cpu().numpy()
 def snapshot(self):return tuple({k:x.detach().float().cpu().numpy().copy() for k,x in d.items()} for d in (self.p,self.m,self.v))
def evaluate(b,seed,size,context):
 x,y,w,rows=batch(seed,0,size,"test",context)
 total=correct=0;ce_sum=0.
 for j in range(0,size,8):
  logits=b.predict(x[j:j+8]);yy=y[j:j+8];mask=w[j:j+8]>0
  z=logits-logits.max(-1,keepdims=True);ce=np.log(np.exp(z).sum(-1))-np.take_along_axis(z,yy[:,:,None],-1)[:,:,0]
  total+=int(mask.sum());correct+=int((logits.argmax(-1)[mask]==yy[mask]).sum());ce_sum+=float(ce[mask].sum())
 # Autoregressive, field-constrained choices use the model's previous predictions.
 action_exact=axis_exact=axis_n=nav=logn=logok=mission=missionok=0;abstain_correct=abstain_total=0
 for kind in ("nav","log","mission"):
  subset=[r for r in rows if r["kind"]==kind]
  for j in range(0,len(subset),8):
   group=subset[j:j+8];seq=[[BOS]+encode(r["prompt"])+[SEP] for r in group];pred=[[] for _ in group]
   fields=FIELDS if kind=="nav" else ([(COUNT,9)] if kind=="log" else [(LEGS+1,1)]+FIELDS+FIELDS)
   for start,count in fields:
    n=context;data=np.zeros((8,n),np.int32)
    for i,ids in enumerate(seq):data[i,:len(ids)]=ids
    z=b.predict(data)
    for i,ids in enumerate(seq):
     choice=start+int(z[i,len(ids)-1,start:start+count].argmax());ids.append(choice);pred[i].append(choice)
   for r,p in zip(group,pred):
    if kind=="log":logn+=1;logok+=int(p==r["actions"]);continue
    if kind=="mission":mission+=1;missionok+=int(p==r["actions"]);continue
    nav+=1;action_exact+=int(p==r["actions"])
    if not r["abstain"]:axis_n+=1;axis_exact+=int(p[1:4]==r["actions"][1:4])
    else:abstain_total+=1;abstain_correct+=int(p[0]==r["actions"][0])
 return {"syntheticHeldoutRows":size,"navigation":nav,"exactTypedPlan":action_exact/max(nav,1),"nonAbstainAxisMood":axis_exact/max(axis_n,1),"axisCases":axis_n,"abstainRecall":abstain_correct/max(abstain_total,1),"abstainCases":abstain_total,"logCountAccuracy":logok/max(logn,1),"logCases":logn,"missionCases":mission,"missionExactPlan":missionok/max(mission,1),"teacherForcedTokenAccuracy":correct/max(total,1),"teacherForcedLoss":ce_sum/max(total,1),"fixtureSha256":fixture(seed,size,context)[1]}
def main():
 ap=argparse.ArgumentParser()
 ap.add_argument("--backend",choices=["mlx-gpu","mlx-cpu","torch-cpu","torch-cuda"],required=True)
 ap.add_argument("--width",type=int,default=512);ap.add_argument("--layers",type=int,default=8);ap.add_argument("--heads",type=int,default=8);ap.add_argument("--ff",type=int,default=2048);ap.add_argument("--context",type=int,default=256)
 ap.add_argument("--precision",choices=["fp32","bf16"],default="fp32");ap.add_argument("--threads",type=int,default=4);ap.add_argument("--batch",type=int,default=16);ap.add_argument("--seed",type=int,default=20261201);ap.add_argument("--steps",type=int,default=12000);ap.add_argument("--lr",type=float,default=3e-4);ap.add_argument("--max-seconds",type=int,default=14400)
 ap.add_argument("--checkpoint-every",type=int,default=500);ap.add_argument("--first-checkpoint",type=int,default=20);ap.add_argument("--eval-size",type=int,default=64);ap.add_argument("--eval-every",type=int,default=250);ap.add_argument("--source-sha",required=True);ap.add_argument("--lane",required=True);ap.add_argument("--store",choices=["s3","local"],default="s3");ap.add_argument("--out",default="/tmp/warpfield-v3");ap.add_argument("--storage-python",default=sys.executable);ap.add_argument("--resume");ap.add_argument("--resume-sha");ap.add_argument("--evaluate-only",action="store_true")
 a=ap.parse_args();c={k:getattr(a,k) for k in ("width","layers","heads","ff","context")}
 assert 64<=a.width<=768 and a.width%a.heads==0 and 1<=a.layers<=12 and 128<=a.context<=256 and 1<=a.batch<=64 and 0<a.steps<=200000 and 0<a.max_seconds<=28800
 saved=load(a);step=0
 if saved:
  meta,p,m,v=saved;assert meta["sourceSha"]==a.source_sha;assert meta["config"]==c and meta["seed"]==a.seed and meta["batch"]==a.batch and meta["steps"]==a.steps and meta["lr"]==a.lr
  step=meta["step"]
 else:
  p=init(c,a.seed);m={k:np.zeros_like(x) for k,x in p.items()};v={k:np.zeros_like(x) for k,x in p.items()}
 count=sum(x.size for x in p.values())
 b=MLX(c,p,m,v,a.backend,a.precision) if a.backend.startswith("mlx") else Torch(c,p,m,v,a.backend,a.precision,a.threads)
 del p,m,v
 start=time.monotonic();last_checkpoint=step;last_time=start;last_metrics=None;tokens=0;last=0
 print(json.dumps({"event":"started","lane":a.lane,"backend":a.backend,"precision":a.precision,"parameters":count,"config":c,"step":step,"targetSteps":a.steps,"sourceSha":a.source_sha,"seed":a.seed,"maxSeconds":a.max_seconds}),flush=True)
 if a.evaluate_only:
  print(json.dumps({"event":"evaluation","step":step,"metrics":evaluate(b,20261209,a.eval_size,a.context)}),flush=True);return
 while step<a.steps and time.monotonic()-start<a.max_seconds:
  x,y,w,_=batch(a.seed,step,a.batch,"train",a.context)
  step+=1;lr=a.lr*min(1,step/100)*(.1+.9*(1+math.cos(math.pi*min(step/a.steps,1)))/2)
  t=time.monotonic();loss,n=b.step(x,y,w,step,lr);dt=time.monotonic()-t
  if not math.isfinite(loss) or not math.isfinite(n):raise RuntimeError("nonfinite optimization step")
  tokens+=int(np.count_nonzero(x));last=loss
  if step<=10 or step%25==0:print(json.dumps({"event":"step","step":step,"loss":loss,"gradNorm":n,"lr":lr,"stepSeconds":dt,"inputTokens":tokens,"elapsedSeconds":time.monotonic()-start}),flush=True)
  if step==a.first_checkpoint or step%a.eval_every==0:
   last_metrics=evaluate(b,20261209,a.eval_size,a.context)
   print(json.dumps({"event":"evaluation","step":step,"metrics":last_metrics}),flush=True)
  if step==a.first_checkpoint or step%a.checkpoint_every==0 or time.monotonic()-last_time>=600:
   receipt=checkpoint(a,c,step,b,last_metrics)
   print(json.dumps({"event":"checkpoint","step":step,"receipt":receipt}),flush=True);last_checkpoint=step;last_time=time.monotonic()
 if last_checkpoint!=step:
  last_metrics=evaluate(b,20261209,a.eval_size,a.context)
  receipt=checkpoint(a,c,step,b,last_metrics);print(json.dumps({"event":"checkpoint","step":step,"receipt":receipt}),flush=True)
 report={"schema":"warpfield.transformer.run.v1","lane":a.lane,"sourceSha":a.source_sha,"backend":a.backend,"parameters":count,"config":c,"step":step,"targetSteps":a.steps,"inputTokensThisAttempt":tokens,"lastLoss":last,"metrics":last_metrics,"seconds":time.monotonic()-start,"status":"completed" if step==a.steps else "wall_time_cap","qualification":"Synthetic heldout; no model promotion or external deployment."}
 print(json.dumps({"event":"terminal","report":report,"receipt":store(a,json.dumps(report,sort_keys=True).encode(),step,"receipt")}),flush=True)
if __name__=="__main__":main()
