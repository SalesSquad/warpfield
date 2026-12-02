"""V5 own-weight neural semantic planner. Distill a frozen local encoder during
training only; inference is a small standalone network, with learned context and
field queries. No handcrafted scope execution. Exact typed task validation.
"""
import argparse, base64, hashlib, json, math, os, sys, time
from pathlib import Path
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
import corpus_v3 as cv
import compose_eval as ce
from select_architecture import challenge
from dataset_v5 import *
class Encoder(nn.Module):
 def __init__(self):
  super().__init__();self.e1=nn.Linear(DIM,192);self.e2=nn.Linear(192,WIDTH)
 def forward(self,x):return F.relu(self.e2(F.relu(self.e1(x))))
class Planner(nn.Module):
 def __init__(self):
  super().__init__();self.encoder=Encoder();self.ctx=nn.Linear(WIDTH*3+META,WIDTH);self.ctx2=nn.Linear(WIDTH,WIDTH);self.state=nn.Linear(STATE,WIDTH)
  self.query=nn.Parameter(torch.randn(14,WIDTH)*.08);self.head=nn.Parameter(torch.randn(14,4,2*WIDTH)*.025);self.bias=nn.Parameter(torch.zeros(14,4))
  self.register_buffer("valid",torch.arange(4)[None,:]<torch.tensor(CARD)[:,None])
 def forward(self,x,meta,state,mask):
  z=self.encoder(x)*mask[:,:,None]
  zero=torch.zeros_like(z[:,:1]);left=torch.cat([zero,z[:,:-1]],1);right=torch.cat([z[:,1:],zero],1)
  z=F.relu(self.ctx(torch.cat([left,z,right,meta],-1)));z=(z+F.relu(self.ctx2(z)))*mask[:,:,None]
  s=F.relu(self.state(state));q=self.query[None]+s[:,None,:]
  score=q@z.transpose(1,2)/math.sqrt(WIDTH);score=score.masked_fill(~mask[:,None,:],-1e4)
  summary=torch.softmax(score,-1)@z
  both=torch.cat([summary,s[:,None,:].expand(-1,14,-1)],-1)
  logits=torch.einsum("bfi,fki->bfk",both,self.head)+self.bias
  return logits.masked_fill(~self.valid[None],-1e4)
def tensors(d):
 return {k:torch.from_numpy(v) for k,v in d.items()}
def model_inputs(d,ids):
 idx=d["idx"][ids].long();n=int((idx>=0).sum(1).max());idx=idx[:,:n];mask=idx>=0
 return d["bank"][idx.clamp_min(0)]*mask[:,:,None],d["meta"][ids,:n],d["state"][ids],mask
def decode(row,logits):
 p=parse(row["prompt"]);kind=p["kind"]
 if kind=="log":return [cv.COUNT+p["count"]]
 v=logits.argmax(-1).tolist();out=[cv.LEGS+1] if kind=="mission" else []
 n=14 if kind=="mission" else 7
 for i in range(0,n,7):
  # Explicit typed execution contract: abstain has neutral state, not guessed motion.
  if v[i]==1:v[i:i+7]=[1,1,1,*p["prior"][2:]]
  out.extend(OFFSETS[j]+v[j] for j in range(i,i+7))
 return out
@torch.no_grad()
def evaluate(model,rows,return_predictions=False):
 model.eval();pred=[];nav=[r for r in rows if r["kind"]!="log"]
 d=tensors(build(nav));cursor=0;logits=[]
 for i in range(0,len(d["idx"]),128):
  ids=torch.arange(i,min(i+128,len(d["idx"])))
  logits.extend(model(*model_inputs(d,ids)).cpu().numpy())
 for r in rows:
  if r["kind"]=="log":pred.append([cv.COUNT+parse(r["prompt"])["count"]])
  else:pred.append(decode(r,logits[cursor]));cursor+=1
 assert cursor==len(logits)
 m=ce.metrics(rows,pred)
 if return_predictions:return m,pred
 return m
def pretrain(model,axes,teacher_path,seed,steps=400):
 bank=atom_bank(axes);texts=[t for t,_ in bank];y=torch.tensor([v for _,v in bank]);x=torch.from_numpy(np.stack([features(t) for t in texts]))
 atom=nn.Linear(WIDTH,len(ce.CLASSES));projection=nn.Linear(WIDTH,384)
 teacher=None
 if teacher_path:
  teacher=torch.from_numpy(ce.encoder(teacher_path,texts))
 opt=torch.optim.AdamW([*model.encoder.parameters(),*atom.parameters(),*projection.parameters()],lr=.002,weight_decay=.01)
 rng=np.random.default_rng(seed);history=[]
 for i in range(steps):
  ids=torch.from_numpy(rng.integers(0,len(x),size=128));h=model.encoder(x[ids]);loss=F.cross_entropy(atom(h),y[ids])
  if teacher is not None:loss=loss+1.5*(1-(F.normalize(projection(h),dim=-1)*teacher[ids]).sum(-1)).mean()
  opt.zero_grad();loss.backward();opt.step()
  if (i+1)%100==0:history.append(float(loss.detach()));print(json.dumps({"event":"pretrain","step":i+1,"loss":float(loss),"distillation":teacher is not None}),flush=True)
 return {"atomRows":len(bank),"steps":steps,"teacherUsed":teacher is not None,"losses":history}
def artifact(model):
 params={}
 for name,v in model.state_dict().items():
  if name=="valid":continue
  z=v.detach().cpu().numpy().astype("<f4")
  params[name]={"shape":list(z.shape),"data":base64.b64encode(z.tobytes()).decode()}
 return {"schema":"warpfield.v5.own-planner.v1","featureDim":DIM,"chunks":CHUNKS,"meta":META,"state":STATE,"width":WIDTH,"card":CARD,"params":params,"inferenceDependencies":"own FP32 tensors; no E5, no LLM, no network"}
def fit(args,axes,train_rows,val_rows,teacher,seed):
 torch.manual_seed(seed);model=Planner();p=pretrain(model,axes,teacher,seed,steps=args.pretrain_steps) if args.pretrain_steps else {"steps":0}
 d=tensors(build(train_rows));opt=torch.optim.AdamW(model.parameters(),lr=.002,weight_decay=.01)
 rng=np.random.default_rng(seed);best=None;history=[]
 steps=args.epochs*math.ceil(len(d["idx"])/args.batch)
 step=0
 for epoch in range(args.epochs):
  model.train();losses=[]
  for ix in np.array_split(rng.permutation(len(d["idx"])),math.ceil(len(d["idx"])/args.batch)):
   ids=torch.from_numpy(ix);logits=model(*model_inputs(d,ids));y=d["y"][ids];mask=d["mask"][ids]
   loss=F.cross_entropy(logits.reshape(-1,4),y.reshape(-1),reduction="none").reshape(-1,14)
   weights=mask*torch.tensor([2.,1,1,1,1,1,1]*2)
   loss=(loss*weights).sum()/weights.sum()
   opt.zero_grad();loss.backward();nn.utils.clip_grad_norm_(model.parameters(),1.);opt.step()
   step+=1
   for g in opt.param_groups:g["lr"]=.002*(.15+.85*(1+math.cos(math.pi*step/steps))/2)
   losses.append(float(loss))
  m=evaluate(model,val_rows);record={"epoch":epoch+1,"loss":float(np.mean(losses)),"exactTypedPlan":m["exactTypedPlan"],"missionExactPlan":m["missionExactPlan"],"abstainRecall":m["abstainRecall"]}
  history.append(record);print(json.dumps({"event":"epoch","seed":seed,**record}),flush=True)
  # Selection uses only training-family lexical validation, not dev/challenge.
  objective=(m["exactTypedPlan"]+m["missionExactPlan"])/2-.5*(1-m["abstainRecall"])
  if best is None or objective>best[0]:best=(objective,{k:v.detach().clone() for k,v in model.state_dict().items()},epoch+1)
  root=Path(args.out);root.mkdir(parents=True,exist_ok=True)
  tmp=root/("training-"+str(bool(teacher))+".tmp");dest=tmp.with_suffix(".pt")
  torch.save({"schema":"warpfield.v5.epoch.v1","sourceSha":args.source_sha,"seed":seed,"epoch":epoch+1,"step":step,"model":model.state_dict(),"optimizer":opt.state_dict(),"best":best,"rng":rng.bit_generator.state,"history":history,"trainSha256":digest(train_rows),"valSha256":digest(val_rows)},tmp)
  os.replace(tmp,dest)
 model.load_state_dict(best[1])
 return model,{"pretraining":p,"epochs":args.epochs,"optimizerSteps":step,"rows":len(d["idx"]),"bestEpoch":best[2],"history":history}
def conventional(axes,teacher,sets):
 old=ce.AX
 try:ce.AX=axes;bank=ce.make_training()
 finally:ce.AX=old
 from sklearn.linear_model import LogisticRegression
 texts=[s for s,_ in bank];y=np.asarray([l for _,l in bank]);prepared={k:[ce.prepare(r["prompt"]) for r in rows] for k,rows in sets.items()}
 phrases=sorted({p for ps in prepared.values() for r in ps if r["kind"]!="log" for _,xs in r["legs"] for p in xs})
 alltext=sorted(set(texts)|set(phrases));ix={s:i for i,s in enumerate(alltext)}
 char=ce.dense_char(alltext);x=char[[ix[s] for s in texts]];z=char[[ix[s] for s in phrases]];out={}
 classifiers={}
 classifiers["expanded_char_nearest"]=ce.nearest(x,y,z)
 lin=LogisticRegression(C=10,max_iter=500,random_state=ce.SEED).fit(x,y);classifiers["expanded_char_linear"]=lin.predict(z)
 if teacher:
  em=ce.encoder(teacher,alltext);x=em[[ix[s] for s in texts]];z=em[[ix[s] for s in phrases]]
  lin=LogisticRegression(C=10,max_iter=500,random_state=ce.SEED).fit(x,y);classifiers["expanded_e5_linear"]=lin.predict(z)
 pi={s:i for i,s in enumerate(phrases)}
 for name,p in classifiers.items():
  out[name]={k:ce.metrics(sets[k],[ce.compose(r,lambda s:int(p[pi[s]])) for r in ps]) for k,ps in prepared.items()}
 return out
def main():
 ap=argparse.ArgumentParser();ap.add_argument("--source-sha",required=True);ap.add_argument("--teacher");ap.add_argument("--out",required=True);ap.add_argument("--rows",type=int,default=30000);ap.add_argument("--epochs",type=int,default=14);ap.add_argument("--batch",type=int,default=128);ap.add_argument("--threads",type=int,default=3);ap.add_argument("--pretrain-steps",type=int,default=400);ap.add_argument("--seed",type=int,default=20261225);ap.add_argument("--ablation",action="store_true");a=ap.parse_args()
 torch.set_num_threads(a.threads);torch.set_num_interop_threads(1);start=time.monotonic();axes,tr,va=lexicons()
 train=rows_from(tr,a.seed,a.rows);val=rows_from(va,20261226,1500)
 sets={"common_development":suite(),"authored_challenge":challenge(),"new_compositions":suite(20261227,1000)}
 print(json.dumps({"event":"started","sourceSha":a.source_sha,"rows":len(train),"validation":len(val),"expandedAtoms":sum(len(v) for g in axes.values() for h in g for v in h),"parameters":sum(p.numel() for p in Planner().parameters()),"teacher":bool(a.teacher)}),flush=True)
 model,training=fit(a,tr,train,val,a.teacher,a.seed)
 # Train-only lexical split is retained in this candidate; no refit on validation/test.
 out={"schema":"warpfield.v5.training.v1","sourceSha":a.source_sha,"seed":a.seed,"training":training,"parameterCount":sum(p.numel() for p in model.parameters()),"validation":evaluate(model,val),"results":{},"dataset":{"trainSha256":digest(train),"valSha256":digest(val),"trainCount":len(train),"valCount":len(val),"trainingAtoms":sum(len(v) for g in tr.values() for h in g for v in h),"fullExpandedAtoms":sum(len(v) for g in axes.values() for h in g for v in h)}}
 for name,rows in sets.items():
  m,p=evaluate(model,rows,True);out["results"][name]={"fixtureSha256":digest(rows),"metrics":m};print(json.dumps({"event":"evaluation","suite":name,"metrics":m}),flush=True)
 dest=Path(a.out);dest.mkdir(parents=True,exist_ok=True)
 raw=json.dumps(artifact(model),separators=(",",":"),sort_keys=True).encode()+b"\n";(dest/"own-planner.json").write_bytes(raw)
 out["artifact"]={"sha256":hashlib.sha256(raw).hexdigest(),"bytes":len(raw)}
 # Exact parity fixture, including raw logits, for independent browser JS implementation.
 probe=sets["authored_challenge"][:12];d=tensors(build(probe))
 with torch.no_grad():logits=model(*model_inputs(d,torch.arange(len(probe)))).cpu().numpy()
 (dest/"parity.json").write_text(json.dumps({"rows":probe,"logits":logits.tolist(),"predictions":[decode(r,l) for r,l in zip(probe,logits)]},ensure_ascii=False,separators=(",",":"))+"\n")
 out["conventional"]=conventional(tr,a.teacher,sets)
 if a.ablation:
  control,training2=fit(a,tr,train,val,None,a.seed);out["no_teacher_ablation"]={"training":training2,"results":{k:evaluate(control,v) for k,v in sets.items()}}
 out["seconds"]=time.monotonic()-start;out["qualification"]="Own weights only at inference; E5 optional teacher at training. Full typed inputs, punctuation-only split. Original V4 fixtures are development, new compositions synthetic with same HOLD lexicon, authored challenge is not blinded. Log count copied. No product promotion."
 (dest/"training-receipt.json").write_text(json.dumps(out,indent=2)+"\n");print(json.dumps({"event":"terminal","results":out["results"],"conventional":out["conventional"],"artifact":out["artifact"],"seconds":out["seconds"]}),flush=True)
if __name__=="__main__":main()
