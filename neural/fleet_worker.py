"""Portable full-model gradient shard worker, for the existing Nexus reducer.
Each host fetches exact source and checkpoint independently. No host-specific path,
scheduler, shared filesystem or server dependency. All five dense layers train.
"""
import argparse, base64, gzip, hashlib, json, os, platform, statistics, time
from pathlib import Path
import numpy as np
from corpus import corpus, F, L, N, SEED
ORDER=[(n,p) for n in ("e1","e2","action","d1","d2") for p in ("weight","bias")]
def sha(b): return hashlib.sha256(b).hexdigest()
def load(path):
 raw=Path(path).read_bytes()
 obj=json.loads(raw.decode().removeprefix("export const weights = ").strip().removesuffix(";"))
 a=obj["artifact"] if obj.get("schema")=="warpfield.fleet.master.v1" else obj
 master=obj.get("float32",{})
 arrays={}
 for n,p in ORDER:
  l=a["layers"][n];key=n+"."+p;shape=(l["output"],l["input"]) if p=="weight" else (l["output"],)
  if master:
   v=np.frombuffer(base64.b64decode(master[key]),dtype="<f4").copy().reshape(shape)
  else:
   v=(np.frombuffer(base64.b64decode(l["weight"]),np.int8).astype(np.float32).reshape(shape)*l["scale"] if p=="weight" else np.asarray(l["bias"],np.float32))
  if not np.isfinite(v).all():raise ValueError("nonfinite checkpoint")
  arrays[key]=v
 return a,arrays,sha(raw)
def data(total,seed,split="train"):
 d=corpus(total,seed,split)
 return d,sha(b"".join(str(x.shape).encode()+x.dtype.str.encode()+x.tobytes(order="C") for x in d))
def forward(p,x,prev,matmul=np.matmul):
 h1=np.maximum(matmul(x,p["e1.weight"].T)+p["e1.bias"],0)
 h=np.maximum(matmul(h1,p["e2.weight"].T)+p["e2.bias"],0)
 action=matmul(h,p["action.weight"].T)+p["action.bias"]
 z=np.concatenate((np.broadcast_to(h[:,None,:],(len(x),L,96)),np.eye(N,dtype=np.float32)[prev],np.broadcast_to(np.eye(L,dtype=np.float32),(len(x),L,L))),axis=-1)
 dh=np.maximum(matmul(z,p["d1.weight"].T)+p["d1.bias"],0)
 tok=matmul(dh,p["d2.weight"].T)+p["d2.bias"]
 return h1,h,action,z,dh,tok
def ce(logits,labels,w):
 z=logits-logits.max(axis=-1,keepdims=True)
 e=np.exp(z);prob=e/e.sum(axis=-1,keepdims=True)
 target=np.take_along_axis(z,labels[...,None],axis=-1)[...,0]
 loss=(np.log(e.sum(axis=-1))-target)*w
 grad=(prob-np.eye(logits.shape[-1],dtype=np.float32)[labels])*w[...,None]
 return float(loss.sum(dtype=np.float64)),grad
def numpy_grad(p,b,matmul=np.matmul):
 x,y,prev,target,mask=b;h1,h,a,z,dh,tok=forward(p,x,prev,matmul)
 al,da=ce(a.reshape(-1,4,3),y,np.broadcast_to(mask[:,None]/4,(len(x),4)));da=da.reshape(-1,12)
 valid=target>=0; dl,dt=ce(tok,np.maximum(target,0),valid.astype(np.float32)/valid.sum(axis=1,keepdims=True).astype(np.float32))
 g={}
 def layer(n,inp,dy):
  m=inp.reshape(-1,inp.shape[-1]);d=dy.reshape(-1,dy.shape[-1])
  g[n+".weight"]=matmul(d.T,m);g[n+".bias"]=d.sum(axis=0)
  return matmul(dy,p[n+".weight"])
 d=layer("d2",dh,dt)*(dh>0);dh_from_decoder=layer("d1",z,d)[:,:,:96].sum(axis=1)
 d=(layer("action",h,da)+dh_from_decoder)*(h>0)
 d=layer("e2",h1,d)*(h1>0);layer("e1",x,d)
 return al+dl,np.concatenate([g[n+"."+k].ravel() for n,k in ORDER]).astype("<f4")
def mlx_grad(p,b,device):
 import mlx.core as mx
 mx.set_default_device(mx.gpu if device=="mlx-gpu" else mx.cpu)
 params={k:mx.array(v) for k,v in p.items()}
 x,y,prev,target,mask=[mx.array(v) for v in b]
 def objective(w):
  h=mx.maximum(mx.maximum(x@w["e1.weight"].T+w["e1.bias"],0)@w["e2.weight"].T+w["e2.bias"],0)
  a=(h@w["action.weight"].T+w["action.bias"]).reshape(-1,4,3)
  z=mx.concatenate((mx.broadcast_to(h[:,None,:],(x.shape[0],L,96)),(prev[:,:,None]==mx.arange(N)[None,None,:]).astype(mx.float32),mx.broadcast_to(mx.eye(L)[None,:,:],(x.shape[0],L,L))),axis=-1)
  tok=mx.maximum(z@w["d1.weight"].T+w["d1.bias"],0)@w["d2.weight"].T+w["d2.bias"]
  al=(mx.logsumexp(a,axis=-1)-mx.take_along_axis(a,y[:,:,None],axis=-1)[:,:,0])*mask[:,None]/4
  valid=target>=0
  dl=(mx.logsumexp(tok,axis=-1)-mx.take_along_axis(tok,mx.maximum(target,0)[:,:,None],axis=-1)[:,:,0])*valid/mx.maximum(valid.sum(axis=1,keepdims=True),1)
  return al.sum()+dl.sum()
 loss,g=mx.value_and_grad(objective)(params)
 mx.eval(loss,g)
 return float(loss.item()),np.concatenate([np.array(g[n+"."+k]).ravel() for n,k in ORDER]).astype("<f4")
def compensated_mlx_grad(p,b):
 import mlx.core as mx
 if not mx.metal.is_available(): raise RuntimeError("Metal unavailable")
 mx.set_default_device(mx.gpu)
 def matmul(a,b):
  if not np.isfinite(a).all() or not np.isfinite(b).all() or np.max(np.abs(a))>65504 or np.max(np.abs(b))>65504:
   raise ValueError("compensated GPU input outside finite FP16 range")
  a,b=mx.array(a),mx.array(b)
  ah=a.astype(mx.float16).astype(mx.float32);al=a-ah
  bh=b.astype(mx.float16).astype(mx.float32);bl=b-bh
  c=(ah@bh)+(ah@bl)+(al@bh)+(al@bl)
  mx.eval(c);out=np.array(c)
  if not np.isfinite(out).all():raise ValueError("nonfinite GPU product")
  return out
 # Same host-side activations, loss and gradient accumulation as the oracle.
 # All matrix products execute on Metal; explicit readbacks, not a resident graph.
 return numpy_grad(p,b,matmul)
def grad(p,b,backend):
 if backend=="numpy":return numpy_grad(p,b)
 if backend=="mlx-gpu-compensated":return compensated_mlx_grad(p,b)
 return mlx_grad(p,b,backend)
def profile(p,b,allow_gpu,include_compensated=False):
 reference=numpy_grad(p,b); choices=["numpy"]
 try:
  import mlx.core
  choices+=["mlx-cpu"]
  if allow_gpu:
   choices+=["mlx-gpu"]
   if include_compensated:choices+=["mlx-gpu-compensated"]
 except ImportError: pass
 results=[]
 for backend in choices:
  try:
   loss,v=grad(p,b,backend);rel=float(np.linalg.norm(v.astype(np.float64)-reference[1])/max(np.linalg.norm(reference[1]),1e-12))
   lossrel=abs(loss-reference[0])/max(abs(reference[0]),1e-12)
   times=[]
   for _ in range(3):
    t=time.perf_counter();grad(p,b,backend);times.append(max(1,round((time.perf_counter()-t)*1000)))
   results.append({"backend":backend,"relativeL2":rel,"relativeLoss":lossrel,"quantumMs":times,"eligible":rel<.001 and lossrel<.001})
  except Exception as e: results.append({"backend":backend,"eligible":False,"error":type(e).__name__+": "+str(e)[:150]})
 eligible=[x for x in results if x["eligible"]]
 if not eligible: raise RuntimeError("no numerically qualified backend")
 return min(eligible,key=lambda x:(max(x["quantumMs"]),x["backend"]))["backend"],results
def run():
 ap=argparse.ArgumentParser()
 ap.add_argument("mode",choices=["profile","shard","evaluate"])
 ap.add_argument("--weights",required=True);ap.add_argument("--source-sha",required=True);ap.add_argument("--worker",required=True)
 ap.add_argument("--total",type=int,default=768);ap.add_argument("--seed",type=int,default=20261203);ap.add_argument("--start",type=int,default=0);ap.add_argument("--count",type=int,default=32)
 ap.add_argument("--work",default="warpfield-full-model-fleet");ap.add_argument("--step",type=int,default=0);ap.add_argument("--id",default="profile")
 ap.add_argument("--backend",choices=["auto","numpy","mlx-cpu","mlx-gpu","mlx-gpu-compensated","mlx-gpu-resident"],default="auto");ap.add_argument("--no-gpu",action="store_true");ap.add_argument("--include-compensated",action="store_true");ap.add_argument("--resident-batch",type=int,choices=[32,64,128,256],default=128);ap.add_argument("--resident-depth",type=int,choices=[1,2,4,8],default=1);ap.add_argument("--out",required=True)
 a=ap.parse_args();artifact,p,weights_sha=load(a.weights)
 if a.no_gpu and a.backend.startswith("mlx-gpu"):ap.error("GPU backend forbidden by --no-gpu")
 if a.backend=="mlx-gpu-resident" and a.mode!="shard":ap.error("resident backend requires shard mode")
 if a.resident_depth!=1 and a.backend!="mlx-gpu-resident":ap.error("pipeline depth requires explicit resident backend")
 assert 0<a.total<=4096 and 0<a.count and 0<=a.start<a.total and a.start+a.count<=a.total
 d,dataset_sha=data(a.total,a.seed,"test" if a.mode=="evaluate" else "train")
 common={"sourceSha":a.source_sha,"work":a.work,"worker":a.worker,"step":a.step,"datasetSha256":dataset_sha,"weightsSha256":weights_sha,"seed":a.seed,"total":a.total,"host":platform.machine(),"python":platform.python_version(),"numpy":np.__version__}
 if a.mode=="evaluate":
  n=0;joint=0;tokens=0;correct=0;loss=0.
  for i in range(0,a.total,64):
   b=tuple(v[i:i+64] for v in d);_,_,act,_,_,tok=forward(p,b[0],b[2]);mask=b[4]>0;valid=b[3]>=0
   pred=act.reshape(-1,4,3).argmax(-1);joint+=int((pred[mask,:3]==b[1][mask,:3]).all(1).sum());n+=int(mask.sum());correct+=int((tok.argmax(-1)[valid]==b[3][valid]).sum());tokens+=int(valid.sum());loss+=numpy_grad(p,b)[0]
  r={**common,"schema":"warpfield.fleet.evaluation.v1","navigation":n,"joint":joint/n,"tokens":tokens,"tokenAccuracy":correct/tokens,"meanLoss":loss/a.total}
 else:
  q=tuple(v[:min(32,a.total)] for v in d)
  best,profiles=profile(p,q,not a.no_gpu,a.include_compensated or a.backend=="mlx-gpu-compensated")
  if a.mode=="profile":r={**common,"schema":"warpfield.fleet.profile.v1","chosen":best,"profiles":profiles,"quantum":len(q[0]),"dimension":sum(v.size for v in p.values())}
  else:
   backend=best if a.backend=="auto" else a.backend
   quantum=64
   if backend=="mlx-gpu-resident":
    from resident_gradient import ResidentGradient
    resident=ResidentGradient(p)
    quantum=a.resident_batch
    # Gate each distinct executed batch shape against the CPU oracle.
    checked=set()
    for i in range(a.start,a.start+a.count,quantum):
     b=tuple(v[i:min(i+quantum,a.start+a.count)] for v in d)
     if len(b[0]) in checked:continue
     ref_loss,ref=numpy_grad(p,b);actual_loss,actual=resident(b)
     rel=float(np.linalg.norm(actual.astype(np.float64)-ref)/max(np.linalg.norm(ref),1e-12))
     lossrel=abs(actual_loss-ref_loss)/max(abs(ref_loss),1e-12)
     eligible=bool(rel<.001 and lossrel<.001)
     profiles.append({"backend":backend,"batch":len(b[0]),"relativeL2":rel,"relativeLoss":lossrel,"eligible":eligible})
     if not eligible:raise RuntimeError("resident GPU failed CPU oracle")
     checked.add(len(b[0]))
    execute=resident
   else:
    if not any(x["backend"]==backend and x["eligible"] for x in profiles):raise RuntimeError("backend failed CPU oracle")
    execute=lambda b:grad(p,b,backend)
   t=time.perf_counter();nparam=sum(v.size for v in p.values());g=np.zeros(nparam,np.float64);loss=0.
   if backend=="mlx-gpu-resident":
    batches=(tuple(v[i:min(i+quantum,a.start+a.count)] for v in d) for i in range(a.start,a.start+a.count,quantum))
    loss,g=resident.accumulate(batches,a.resident_depth)
   else:
    for i in range(a.start,a.start+a.count,quantum):
     b=tuple(v[i:min(i+quantum,a.start+a.count)] for v in d);l,v=execute(b);g+=v;loss+=l
   raw=g.astype("<f4").tobytes();assert np.isfinite(g).all() and np.isfinite(loss)
   r={**common,"schema":"warpfield.fleet.gradient.v1","id":a.id,"start":a.start,"count":a.count,"reduction":"sum","dimension":nparam,"lossSum":loss,"gradientSha256":sha(raw),"gradientGzip":base64.b64encode(gzip.compress(raw,mtime=0)).decode(),"backend":backend,"profiles":profiles,"computeMs":round((time.perf_counter()-t)*1000,3)}
 if a.mode=="shard" and r["backend"]=="mlx-gpu-resident":r.update(residentBatch=quantum,residentDepth=a.resident_depth)
 Path(a.out).write_text(json.dumps(r,separators=(",",":"))+"\n")
 print(json.dumps({k:v for k,v in r.items() if k!="gradientGzip"},indent=2))
if __name__=="__main__":run()
