"""V5.1: distill an own-weight semantic atom classifier and compose typed edits.
Same expanded training lexicon as V5, with train-only generic augmentation.
Matched supervised control; frozen E5 appears only in teacher preparation.
Selection on held-out training atoms, not V4 development/challenge.
"""
import argparse, base64, hashlib, json, math, random, re, time
from pathlib import Path
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from sklearn.linear_model import LogisticRegression
import compose_eval as ce
from dataset_v5 import lexicons,rows_from,atom_bank,features,suite,digest,WIDTH,DIM
from select_architecture import challenge
from train_v5 import Encoder
class Student(nn.Module):
 def __init__(self):
  super().__init__();self.encoder=Encoder();self.classifier=nn.Linear(WIDTH,len(ce.CLASSES))
 def forward(self,x):return self.classifier(self.encoder(x))
def training_bank(axes,seed):
 base=atom_bank(axes);rng=random.Random(seed)
 labels={}
 for text,y in base:
  text=ce.norm(text);forms=[text]
  for pre,post in [(""," please"),(""," now"),("please ",""),(""," tack"),(""," kiitos")]:
   forms.append(ce.norm(pre+text+post))
  # Orthographic noise, never invent a different semantic target.
  eligible=[m for m in re.finditer(r"[^\W_]{6,}",text) if m.group() not in ("without","disable","enable","instead","tehostus")]
  if eligible:
   m=rng.choice(eligible);j=rng.randrange(m.start()+2,m.end()-1)
   forms.append(text[:j]+text[j+1:]);forms.append(text[:j]+text[j]+text[j:])
  for v in forms:labels.setdefault(v,set()).add(y)
 return [(s,next(iter(y))) for s,y in sorted(labels.items()) if len(y)==1],base
def precompute(rows):
 prepared=[ce.prepare(r["prompt"]) for r in rows]
 phrases=sorted({p for r in prepared if r["kind"]!="log" for _,xs in r["legs"] for p in xs})
 x=torch.from_numpy(np.stack([features(p) for p in phrases]));idx={s:i for i,s in enumerate(phrases)}
 return prepared,phrases,x,idx
@torch.no_grad()
def probs(model,x):
 model.eval();return torch.softmax(model(x),dim=-1).numpy()
def evaluate(rows,prepared,p,threshold=0.):
 pp,phr,x,idx=prepared
 preds=[]
 def classify(t):
  v=p[idx[t]]
  return len(ce.CLASSES)-1 if v.max()<threshold else int(v.argmax())
 for r in pp:preds.append(ce.compose(r,classify))
 return ce.metrics(rows,preds),preds
def fit(x,y,teacher,embed,val,valprep,seed,steps,distill):
 torch.manual_seed(seed);m=Student();aux=nn.Linear(WIDTH,384)
 opt=torch.optim.AdamW([*m.parameters(),*aux.parameters()],lr=.002,weight_decay=.01);rng=np.random.default_rng(seed);best=None;hist=[]
 for i in range(steps):
  ids=torch.from_numpy(rng.integers(0,len(x),size=128));h=m.encoder(x[ids]);z=m.classifier(h)
  loss=F.cross_entropy(z,y[ids])
  if distill:
   # Soft teacher probabilities are aligned to the exact class ordering.
   kd=F.kl_div(F.log_softmax(z/2,dim=-1),teacher[ids],reduction="batchmean")*4
   cosine=(1-(F.normalize(aux(h),dim=-1)*embed[ids]).sum(-1)).mean()
   loss=loss+.6*kd+.6*cosine
  opt.zero_grad();loss.backward();nn.utils.clip_grad_norm_(m.parameters(),1.);opt.step()
  opt.param_groups[0]["lr"]=.002*(.15+.85*(1+math.cos(math.pi*(i+1)/steps))/2)
  if (i+1)%100==0 or i+1==steps:
   p=probs(m,valprep[2])
   # Joint selection by typed whole-task quality and abstention on validation.
   for threshold in (0.,.45,.6,.75):
    r,_=evaluate(val,valprep,p,threshold)
    objective=(r["exactTypedPlan"]+r["missionExactPlan"])/2-.5*(1-r["abstainRecall"])
    if best is None or objective>best[0]:best=(objective,{k:v.detach().clone() for k,v in m.state_dict().items()},threshold,i+1,r)
   hist.append({"step":i+1,"loss":float(loss.detach()),"bestObjective":best[0]});print(json.dumps({"event":"train","distill":distill,**hist[-1]}),flush=True)
   m.train()
 m.load_state_dict(best[1]);return m,{"steps":steps,"selectedStep":best[3],"threshold":best[2],"validation":best[4],"history":hist}
def artifact(model,threshold):
 p={}
 for k,v in model.state_dict().items():
  z=v.detach().numpy().astype("<f4");p[k]={"shape":list(z.shape),"data":base64.b64encode(z.tobytes()).decode()}
 return {"schema":"warpfield.v5.own-atom-planner.v1","featureDim":DIM,"width":WIDTH,"classes":[list(x) for x in ce.CLASSES],"threshold":threshold,"params":p,"inferenceDependencies":"own FP32 tensors + explicit typed grammar; no E5 or network"}
def main():
 ap=argparse.ArgumentParser();ap.add_argument("--source-sha",required=True);ap.add_argument("--teacher",required=True);ap.add_argument("--out",required=True);ap.add_argument("--steps",type=int,default=1500);ap.add_argument("--threads",type=int,default=2);a=ap.parse_args()
 torch.set_num_threads(a.threads);torch.set_num_interop_threads(1);start=time.monotonic();_,tr,va=lexicons();bank,base=training_bank(tr,20261235)
 texts=[s for s,_ in bank];y=torch.tensor([v for _,v in bank]);x=torch.from_numpy(np.stack([features(t) for t in texts]))
 alltext=sorted(set(texts)|{s for s,_ in base});em=ce.encoder(a.teacher,alltext);ix={s:i for i,s in enumerate(alltext)}
 clean=em[[ix[s] for s,_ in base]];teacher=LogisticRegression(C=10,max_iter=500,random_state=20261235).fit(clean,np.asarray([v for _,v in base]))
 assert teacher.classes_.tolist()==list(range(len(ce.CLASSES)))
 emb=em[[ix[s] for s in texts]];z=teacher.decision_function(emb)
 target=torch.softmax(torch.from_numpy(z.astype(np.float32))/2,dim=-1);embed=torch.from_numpy(emb)
 val=rows_from(va,20261226,1500);valprep=precompute(val)
 sets={"common_development":suite(),"authored_challenge":challenge(),"new_compositions":suite(20261227,1000)};preps={k:precompute(v) for k,v in sets.items()}
 root=Path(a.out);root.mkdir(parents=True,exist_ok=True)
 report={"schema":"warpfield.v5.atom-composition.v1","sourceSha":a.source_sha,"trainingRows":len(bank),"cleanRows":len(base),"trainSha256":digest(bank),"validationSha256":digest(val),"parameters":sum(p.numel() for p in Student().parameters()),"teacherRevision":Path(a.teacher).name,"results":{}}
 print(json.dumps({"event":"started","trainingRows":len(bank),"cleanRows":len(base),"parameters":report["parameters"],"stepsEach":a.steps}),flush=True)
 for name,distill in [("supervised",False),("distilled",True)]:
  m,t=fit(x,y,target,embed,val,valprep,20261236,a.steps,distill);raw=json.dumps(artifact(m,t["threshold"]),sort_keys=True,separators=(",",":")).encode()+b"\n"
  (root/(name+"-atom.json")).write_bytes(raw)
  r={"training":t,"artifact":{"sha256":hashlib.sha256(raw).hexdigest(),"bytes":len(raw)},"suites":{}}
  for k,rows in sets.items():
   metrics,pred=evaluate(rows,preps[k],probs(m,preps[k][2]),t["threshold"])
   r["suites"][k]={"fixtureSha256":digest(rows),"metrics":metrics};print(json.dumps({"event":"evaluation","arm":name,"suite":k,"metrics":metrics}),flush=True)
   if k=="common_development":(root/(name+"-fixture.json")).write_text(json.dumps({"rows":rows,"predictions":pred},ensure_ascii=False,separators=(",",":"))+"\n")
  report["results"][name]=r
 report["seconds"]=time.monotonic()-start;report["qualification"]="Two matched own-weight arms; E5 is training-only in distilled arm. Handwritten V4 scope grammar and grounded log copy, not pure learned full-input planning. All suites synthetic or agent-authored; no general language or deployment qualification."
 (root/"atom-receipt.json").write_text(json.dumps(report,indent=2)+"\n")
 print(json.dumps({"event":"terminal","seconds":report["seconds"],"results":{k:{"artifact":v["artifact"],"suites":v["suites"]} for k,v in report["results"].items()}}),flush=True)
if __name__=="__main__":main()
