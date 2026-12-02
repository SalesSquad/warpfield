"""Train two full neural networks from the actual Rust/WASM flight transition stream.
Portable NumPy CPU implementation, no large local datasets. Exact immutable GitHub
checkpoint on the lane branch, independently authenticated on the executor.
"""
import argparse, base64, hashlib, json, math, os, subprocess, sys, time
from pathlib import Path
import numpy as np
REPO="SalesSquad/warpfield"
HERE=Path(__file__).resolve().parent
def sha(raw):return hashlib.sha256(raw).hexdigest()
def encode(a):return {"shape":list(a.shape),"data":base64.b64encode(a.astype("<f4").tobytes()).decode()}
def decode(a):return np.frombuffer(base64.b64decode(a["data"]),dtype="<f4").copy().reshape(a["shape"])
def gh(endpoint,method="GET",body=None):
 args=["gh","api","--method",method,endpoint]
 if body is not None:args+=["--input","-"]
 p=subprocess.run(args,input=json.dumps(body).encode() if body is not None else None,capture_output=True,check=True,timeout=180)
 return json.loads(p.stdout)
def publish(branch,path,raw,previous):
 if branch!="warpfield/spatial-v3-campaign" or path!="neural/v3/spatial-checkpoints/latest.json":raise ValueError("lane write scope")
 data={"message":"Warpfield spatial candidate checkpoint "+sha(raw)[:12],"branch":branch,"content":base64.b64encode(raw).decode()}
 if previous:data["sha"]=previous
 r=gh(f"repos/{REPO}/contents/{path}","PUT",data)
 blob=r["content"]["sha"]
 actual=gh(f"repos/{REPO}/git/blobs/{blob}")
 b=base64.b64decode(actual["content"])
 if b!=raw:raise RuntimeError("checkpoint readback mismatch")
 return {"blob":blob,"commit":r["commit"]["sha"],"sha256":sha(raw),"bytes":len(raw),"readbackVerified":True}
class Net:
 def __init__(self,n,h,o,rng,saved=None):
  shapes={"w1":(n,h),"b1":(h,),"w2":(h,h),"b2":(h,),"w3":(h,o),"b3":(o,)}
  self.p={k:(rng.standard_normal(s,dtype=np.float32)*math.sqrt(2/s[0]) if k.startswith("w") else np.zeros(s,np.float32)) for k,s in shapes.items()}
  self.m={k:np.zeros_like(v) for k,v in self.p.items()};self.v={k:np.zeros_like(v) for k,v in self.p.items()}
  if saved:
   for dest,key in [(self.p,"p"),(self.m,"m"),(self.v,"v")]:
    for k in shapes:
     x=decode(saved[key][k]);assert x.shape==shapes[k] and np.isfinite(x).all();dest[k]=x
 def forward(self,x):
  a=np.maximum(x@self.p["w1"]+self.p["b1"],0);b=np.maximum(a@self.p["w2"]+self.p["b2"],0);return a,b,b@self.p["w3"]+self.p["b3"]
 def step(self,x,y,step,lr):
  a,b,out=self.forward(x);e=out-y;loss=float(np.mean(e*e));d=2*e/e.size;g={"w3":b.T@d,"b3":d.sum(0)};d=(d@self.p["w3"].T)*(b>0);g.update(w2=a.T@d,b2=d.sum(0));d=(d@self.p["w2"].T)*(a>0);g.update(w1=x.T@d,b1=d.sum(0))
  n=math.sqrt(sum(float(np.sum(v*v,dtype=np.float64)) for v in g.values()));clip=min(1.,1./max(n,1e-12))
  for k in self.p:
   z=g[k]*clip;self.m[k]=.9*self.m[k]+.1*z;self.v[k]=.95*self.v[k]+.05*z*z
   self.p[k]-=lr*((self.m[k]/(1-.9**step))/(np.sqrt(self.v[k]/(1-.95**step))+1e-8)+(.001*self.p[k] if k.startswith("w") else 0))
  return loss
 def snapshot(self):return {key:{k:encode(v) for k,v in d.items()} for key,d in [("p",self.p),("m",self.m),("v",self.v)]}
def read_exact(f,n):
 chunks=[];left=n
 while left:
  b=f.read(left)
  if not b:raise EOFError("trajectory producer terminated")
  chunks.append(b);left-=len(b)
 return b"".join(chunks)
def main():
 ap=argparse.ArgumentParser();ap.add_argument("--wasm",required=True);ap.add_argument("--source-sha",required=True);ap.add_argument("--steps",type=int,default=8192);ap.add_argument("--batch",type=int,default=256);ap.add_argument("--width",type=int,default=256);ap.add_argument("--seed",type=int,default=20261210);ap.add_argument("--max-seconds",type=int,default=7200);ap.add_argument("--checkpoint-every",type=int,default=1000);ap.add_argument("--first-checkpoint",type=int,default=25);ap.add_argument("--eval-episodes",type=int,default=32);ap.add_argument("--branch",default="warpfield/spatial-v3-campaign");ap.add_argument("--resume-blob");a=ap.parse_args()
 assert 0<a.steps<=65536 and 16<=a.batch<=2048 and 32<=a.width<=512 and 0<a.max_seconds<=28800
 wasm=Path(a.wasm).resolve();wasmhash=sha(wasm.read_bytes());rng=np.random.default_rng(a.seed);step=0;prior=None;old=None
 config={"width":a.width,"batch":a.batch,"seed":a.seed,"targetSteps":a.steps}
 if a.resume_blob:
  obj=gh(f"repos/{REPO}/git/blobs/{a.resume_blob}");raw=base64.b64decode(obj["content"]);old=json.loads(raw)
  assert old["schema"]=="warpfield.spatial.checkpoint.v1" and old["config"]==config and old["sourceSha"]==a.source_sha and old["wasmSha256"]==wasmhash
  step=old["step"];prior=a.resume_blob
 policy=Net(12,a.width,3,rng,old["policyOptimizer"] if old else None);dyn=Net(15,a.width,6,rng,old["dynamicsOptimizer"] if old else None)
 count=sum(x.size for net in (policy,dyn) for x in net.p.values())
 start=time.monotonic();last=step;losses=[];datalines=0
 print(json.dumps({"event":"started","parameters":count,"sourceSha":a.source_sha,"wasmSha256":wasmhash,"step":step,"targetSteps":a.steps,"targetRows":a.steps*a.batch,"config":config}),flush=True)
 proc=subprocess.Popen(["node",str(HERE/"spatial_collect.mjs"),"collect",str(wasm),str(a.seed),str(step),str(a.steps-step),str(a.batch)],stdout=subprocess.PIPE)
 def save():
  nonlocal prior,last
  obj={"schema":"warpfield.spatial.checkpoint.v1","sourceSha":a.source_sha,"wasmSha256":wasmhash,"config":config,"step":step,"rows":step*a.batch,"parameterCount":count,"policy":{k:encode(v) for k,v in policy.p.items()},"dynamics":{k:encode(v) for k,v in dyn.p.items()},"policyOptimizer":policy.snapshot(),"dynamicsOptimizer":dyn.snapshot(),"lastLosses":losses[-1] if losses else None}
  # Evaluate actual free-running trajectories, independent heldout scenario seeds.
  if step==a.first_checkpoint or step%2000==0 or step==a.steps:
   r=subprocess.run(["node",str(HERE/"spatial_collect.mjs"),"evaluate",str(wasm),"20261211",str(a.eval_episodes)],input=json.dumps(obj).encode(),capture_output=True,timeout=600,check=True);obj["closedLoop"]=json.loads(r.stdout);print(json.dumps({"event":"closed-loop","step":step,"metrics":obj["closedLoop"]}),flush=True)
  raw=json.dumps(obj,separators=(",",":"),sort_keys=True).encode();receipt=publish(a.branch,"neural/v3/spatial-checkpoints/latest.json",raw,prior);prior=receipt["blob"];last=step;print(json.dumps({"event":"checkpoint","step":step,"receipt":receipt}),flush=True)
 try:
  while step<a.steps and time.monotonic()-start<a.max_seconds:
   raw=read_exact(proc.stdout,a.batch*24*4);data=np.frombuffer(raw,dtype="<f4").reshape(a.batch,24)
   if not np.isfinite(data).all():raise ValueError("nonfinite data")
   step+=1;lr=.001*min(1,step/30)*(.1+.9*(1+math.cos(math.pi*step/a.steps))/2)
   p=policy.step(data[:,:12],data[:,12:15],step,lr);d=dyn.step(np.concatenate((data[:,:12],data[:,15:18]),axis=1),data[:,18:24],step,lr)
   assert math.isfinite(p) and math.isfinite(d);losses.append([p,d]);datalines+=a.batch
   if step<=10 or step%100==0:print(json.dumps({"event":"step","step":step,"rows":step*a.batch,"policyLoss":p,"dynamicsLoss":d,"seconds":time.monotonic()-start}),flush=True)
   if step==a.first_checkpoint or step%a.checkpoint_every==0:save()
  if last!=step:save()
  print(json.dumps({"event":"terminal","step":step,"rows":step*a.batch,"rowsThisAttempt":datalines,"status":"completed" if step==a.steps else "wall_time_cap","lastBlob":prior,"seconds":time.monotonic()-start}),flush=True)
 finally:
  if proc.poll() is None:proc.terminate()
  proc.wait(timeout=10)
if __name__=="__main__":main()
