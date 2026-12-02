"""V6 learned subword student, matched random/active training arms.
Only existing source-generated multilingual data; no claim of licensed open-world or human corpus.
Frozen E5 used for offline teacher targets; inference needs only compact int8 own weights.
"""
import argparse, base64, hashlib, json, math, random, re, struct, time
from pathlib import Path
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from sklearn.linear_model import LogisticRegression
import compose_eval as ce
from dataset_v5 import lexicons,rows_from,atom_bank,suite,digest
from select_architecture import challenge
from train_atoms import training_bank
B=32768;D=32;C=len(ce.CLASSES)
SEED=20261240
def fnv(s):
 h=2166136261
 for b in s.encode("utf-8"):h=((h^b)*16777619)&0xffffffff
 return h
def ids(text):
 out=[]
 for word in re.findall(r"[^\W_]+",text.lower(),re.UNICODE):
  w="^"+word+"$"
  out.extend(fnv(w[i:i+n])%B for n in range(1,6) for i in range(len(w)-n+1))
  out.append(fnv("W:"+word)%B)
 return out[:256] or [0]
def padded(texts):
 a=[ids(t) for t in texts];n=max(map(len,a))
 x=np.zeros((len(a),n),np.int32);m=np.zeros_like(x,np.float32)
 for i,v in enumerate(a):x[i,:len(v)]=v;m[i,:len(v)]=1
 return torch.from_numpy(x),torch.from_numpy(m)
class Model(nn.Module):
 def __init__(self):
  super().__init__();self.embedding=nn.Embedding(B,D,sparse=True);self.head=nn.Linear(D,C);self.teacher_projection=nn.Linear(D,384)
  nn.init.normal_(self.embedding.weight,0,.08)
 def forward(self,x,m):
  e=(self.embedding(x.long())*m[:,:,None]).sum(1)/m.sum(1,keepdim=True).clamp_min(1)
  return self.head(e),self.teacher_projection(e)
@torch.no_grad()
def probs(model,x,m):
 model.eval();out=[]
 for i in range(0,len(x),256):out.append(torch.softmax(model(x[i:i+256],m[i:i+256])[0],dim=-1).numpy())
 return np.concatenate(out)
def precompute(rows):
 ps=[ce.prepare(r["prompt"]) for r in rows];phr=sorted({p for r in ps if r["kind"]!="log" for _,xs in r["legs"] for p in xs})
 x,m=padded(phr)
 return ps,phr,x,m,{s:i for i,s in enumerate(phr)}
def predictions(rows,prep,p,threshold=0.):
 ps,phr,x,m,idx=prep
 return [ce.compose(r,lambda t: C-1 if p[idx[t]].max()<threshold else int(p[idx[t]].argmax())) for r in ps]
def evaluate(rows,prep,p,threshold):
 pred=predictions(rows,prep,p,threshold)
 return ce.metrics(rows,pred),pred
def optimize(m,x,mask,y,teacher,embed,indices,steps,seed,distill=True):
 sparse=torch.optim.SparseAdam([m.embedding.weight],lr=.015)
 dense=torch.optim.AdamW([*m.head.parameters(),*m.teacher_projection.parameters()],lr=.003,weight_decay=.01)
 rng=np.random.default_rng(seed);history=[]
 m.train()
 for i in range(steps):
  ix=torch.from_numpy(rng.choice(indices,128,replace=True));z,e=m(x[ix],mask[ix])
  loss=F.cross_entropy(z,y[ix])
  if distill:loss=loss+.6*F.kl_div(F.log_softmax(z/2,dim=-1),teacher[ix],reduction="batchmean")*4+.6*(1-(F.normalize(e,dim=-1)*embed[ix]).sum(-1)).mean()
  sparse.zero_grad();dense.zero_grad();loss.backward();sparse.step();dense.step()
  if (i+1)%200==0 or i+1==steps:history.append(float(loss.detach()));print(json.dumps({"event":"train","step":i+1,"loss":history[-1],"pool":len(indices)}),flush=True)
 return history
def quantize(model):
 # One global symmetric int8 embedding scale, per-tensor int8 head scale.
 e=model.embedding.weight.detach().numpy();w=model.head.weight.detach().numpy();bias=model.head.bias.detach().numpy().astype("<f4")
 es=max(float(np.abs(e).max())/127,1e-8);ws=max(float(np.abs(w).max())/127,1e-8)
 eq=np.round(e/es).clip(-127,127).astype(np.int8);wq=np.round(w/ws).clip(-127,127).astype(np.int8)
 # Little-endian header + row-major signed values + fp32 bias. Versioned format.
 raw=struct.pack("<4sIIIIff",b"WFS6",1,B,D,C,es,ws)+eq.tobytes()+wq.tobytes()+bias.tobytes()
 assert len(raw)<=1_200_000
 return raw,eq,wq,bias,es,ws
def q_probs(q,x,mask):
 _,e,w,b,es,ws=q
 x=x.numpy();mask=mask.numpy();s=(e[x].astype(np.int32)*mask[:,:,None]).sum(1,dtype=np.float32)/mask.sum(1,keepdims=True)
 z=s@w.T*(es*ws)+b;z=z-z.max(1,keepdims=True);p=np.exp(z);return p/p.sum(1,keepdims=True)
def coverage(rows,pred):
 clear=[r for r,p in zip(rows,pred) if r["kind"]=="nav" and not r["abstain"]]
 passed=sum(1 for r,p in zip(rows,pred) if r["kind"]=="nav" and not r["abstain"] and p[0]==ce.MODE)
 return passed/max(1,len(clear))
def main():
 ap=argparse.ArgumentParser();ap.add_argument("--source-sha",required=True);ap.add_argument("--teacher",required=True);ap.add_argument("--out",required=True);ap.add_argument("--steps",type=int,default=1500);ap.add_argument("--pool-cap",type=int,default=15102);ap.add_argument("--threads",type=int,default=3);a=ap.parse_args()
 assert a.steps>=400
 torch.set_num_threads(a.threads);torch.set_num_interop_threads(1);start=time.monotonic();_,tr,va=lexicons();aug,clean=training_bank(tr,20261235)
 clean=sorted({(ce.norm(t),l) for t,l in clean});clean_set={t for t,l in clean};extra=[(t,l) for t,l in aug if t not in clean_set]
 rng=np.random.default_rng(SEED);rng.shuffle(extra);extra=extra[:max(0,a.pool_cap-len(clean))]
 bank=clean+extra;texts=[t for t,l in bank];y=torch.tensor([l for t,l in bank]);x,mask=padded(texts)
 print(json.dumps({"event":"pool","sourceSha":a.source_sha,"uniqueAtoms":len(set(texts)),"clean":len(clean),"params":B*D+D*C+C}),flush=True)
 # Existing E5 local checkpoint; training lexicon only, no test text during mining.
 em=ce.encoder(a.teacher,texts)
 teacher=LogisticRegression(C=10,max_iter=500,random_state=SEED).fit(em[:len(clean)],y[:len(clean)].numpy())
 assert teacher.classes_.tolist()==list(range(C))
 z=teacher.decision_function(em).astype(np.float32)
 tp=torch.softmax(torch.from_numpy(z)/2,dim=-1);embed=torch.from_numpy(em)
 val=rows_from(va,20261226,1500);vp=precompute(val)
 # Additional synthetic abstention calibration rows; not a human safety test.
 cal=rows_from(va,20261241,1600);cp=precompute(cal)
 sets={"common_development":suite(),"authored_challenge":challenge(),"new_compositions":suite(20261227,1000)}
 pp={k:precompute(v) for k,v in sets.items()}
 torch.manual_seed(SEED);initial=Model();warm=optimize(initial,x,mask,y,tp,embed,np.arange(len(clean)),300,SEED)
 p=probs(initial,x,mask);q=torch.softmax(torch.from_numpy(z),dim=-1).numpy();avg=(p+q)/2
 js=.5*((p*np.log(np.maximum(p,1e-9)/np.maximum(avg,1e-9))).sum(1)+(q*np.log(np.maximum(q,1e-9)/np.maximum(avg,1e-9))).sum(1))
 # Gold is available for this synthetic pool. Teacher precision is audited;
 # exclude teacher disagreements from both random and active candidate pools.
 confidence=q.max(1);gold=y.numpy();eligible=np.flatnonzero((np.arange(len(bank))>=len(clean))&(q.argmax(1)==gold)&(confidence>=.35))
 if len(eligible)<C:raise RuntimeError("insufficient eligible mining examples")
 active=[];random_set=[];r=np.random.default_rng(SEED+1)
 for cls in range(C):
  idx=eligible[gold[eligible]==cls];k=min(300,len(idx))
  active.extend(idx[np.argsort(-js[idx],kind="stable")[:k]].tolist());random_set.extend(r.choice(idx,k,replace=False).tolist())
 print(json.dumps({"event":"mining","eligible":len(eligible),"teacherAgreement":float((q.argmax(1)==gold).mean()),"selectedEach":len(active),"activeMeanJS":float(js[active].mean()),"randomMeanJS":float(js[random_set].mean())}),flush=True)
 root=Path(a.out);root.mkdir(parents=True,exist_ok=True)
 report={"schema":"warpfield.v6.subword.v1","sourceSha":a.source_sha,"teacherRevision":Path(a.teacher).name,"poolRows":len(bank),"distinctSurfaces":len(set(texts)),"cleanRows":len(clean),"eligible":len(eligible),"selectedEach":len(active),"teacherAgreementWithSyntheticLabels":float((q.argmax(1)==gold).mean()),"activeMeanJS":float(js[active].mean()),"randomMeanJS":float(js[random_set].mean()),"trainPoolSha256":digest(bank),"activeIndicesSha256":digest(active),"randomIndicesSha256":digest(random_set),"stepsEach":a.steps,"results":{}}
 for name,extra_indices in [("random",random_set),("active",active)]:
  m=Model();m.load_state_dict(initial.state_dict())
  history=optimize(m,x,mask,y,tp,embed,np.asarray(list(range(len(clean)))+extra_indices),a.steps-300,SEED+2)
  quant=quantize(m);raw=quant[0];(root/(name+".bin")).write_bytes(raw)
  # Calibrate on separate synthetic calibration only; choose minimum threshold meeting
  # zero wrong clearance AND maximizing task accuracy. If none meets both goals, retain
  # strict review-only mode, not a safety assertion.
  calprob=q_probs(quant,cp[2],cp[3]);best=None
  for threshold in np.linspace(0,1,101):
   met,pred=evaluate(cal,cp,calprob,float(threshold));cov=coverage(cal,pred)
   key=(met["wrongClearOnAbstain"]==0 and cov>=.6,-met["wrongClearOnAbstain"],(met["exactTypedPlan"]+met["missionExactPlan"])/2,cov,-threshold)
   if best is None or key>best[0]:best=(key,float(threshold),met,cov)
  threshold=best[1];r={"artifactSha256":hashlib.sha256(raw).hexdigest(),"artifactBytes":len(raw),"parameterCount":B*D+D*C+C,"trainingHistory":warm+history,"calibration":{"threshold":threshold,"metrics":best[2],"coverage":best[3],"passesSyntheticTarget":bool(best[0][0]),"fixtureSha256":digest(cal)},"validation":evaluate(val,vp,q_probs(quant,vp[2],vp[3]),threshold)[0],"suites":{}}
  for k,rows in sets.items():
   prep=pp[k];f=probs(m,prep[2],prep[3]);q2=q_probs(quant,prep[2],prep[3]);fm,fp=evaluate(rows,prep,f,0.);qm,qp=evaluate(rows,prep,q2,0.);sm,sp=evaluate(rows,prep,q2,threshold)
   r["suites"][k]={"fixtureSha256":digest(rows),"float":fm,"int8":qm,"selective":sm,"coverage":coverage(rows,sp),"atomTop1Agreement":float((f.argmax(1)==q2.argmax(1)).mean()),"floatInt8PlanMatches":sum(i==j for i,j in zip(fp,qp))}
   if k=="common_development":
    (root/(name+"-fixture.json")).write_text(json.dumps({"rows":rows,"predictions":qp,"selectivePredictions":sp,"threshold":threshold},ensure_ascii=False,separators=(",",":"))+"\n")
  report["results"][name]=r;print(json.dumps({"event":"arm","arm":name,"artifactBytes":len(raw),"threshold":threshold,"calibrationPass":bool(best[0][0]),"results":{k:{"nav":v["int8"]["exactTypedPlan"],"mission":v["int8"]["missionExactPlan"],"selectiveWrongClear":v["selective"]["wrongClearOnAbstain"]} for k,v in r["suites"].items()}}),flush=True)
 report["seconds"]=time.monotonic()-start;report["qualification"]="Synthetic augmentation/mining, not a million licensed naturally occurring spans; matched steps and candidate count. Frozen teacher training only. Handcrafted V4 scope grammar. Quantized own inference. No human calibration or production promotion."
 (root/"subword-receipt.json").write_text(json.dumps(report,indent=2)+"\n")
 print(json.dumps({"event":"terminal","seconds":report["seconds"],"selectedEach":report["selectedEach"],"artifactHashes":{k:v["artifactSha256"] for k,v in report["results"].items()}}),flush=True)
if __name__=="__main__":main()
