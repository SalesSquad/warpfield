"""Recover a completed, source-bound training run after comparator reporting failure.
Do not repeat optimization; verify the selected artifact against original checkpoint.
"""
import argparse,json,hashlib,time
from pathlib import Path
import numpy as np
import torch
from dataset_v5 import *
from train_v5 import Planner,artifact,evaluate,conventional
def main():
 ap=argparse.ArgumentParser();ap.add_argument("--out",required=True);ap.add_argument("--log",required=True);ap.add_argument("--teacher",required=True);ap.add_argument("--training-source",required=True);ap.add_argument("--source-sha",required=True);ap.add_argument("--seed",type=int,default=20261225);ap.add_argument("--rows",type=int,default=30000);a=ap.parse_args()
 torch.set_num_threads(3);torch.set_num_interop_threads(1);start=time.monotonic();root=Path(a.out)
 ck=root/"training-True.pt";p=torch.load(ck,map_location="cpu",weights_only=False)
 assert p["sourceSha"]==a.training_source and p["seed"]==a.seed and p["epoch"]==14
 axes,tr,va=lexicons();rows=rows_from(tr,a.seed,a.rows);val=rows_from(va,20261226,1500)
 assert p["trainSha256"]==digest(rows) and p["valSha256"]==digest(val)
 model=Planner();model.load_state_dict(p["best"][1])
 raw=json.dumps(artifact(model),sort_keys=True,separators=(",",":")).encode()+b"\n"
 assert raw==(root/"own-planner.json").read_bytes()
 logs=[]
 for line in Path(a.log).read_text().splitlines():
  try:logs.append(json.loads(line))
  except json.JSONDecodeError:pass
 pre=[x for x in logs if x.get("event")=="pretrain"]
 training={"pretraining":{"steps":400,"teacherUsed":True,"atomRows":len(atom_bank(tr)),"losses":[x["loss"] for x in pre]},"epochs":p["epoch"],"optimizerSteps":p["step"],"bestEpoch":p["best"][2],"history":p["history"]}
 sets={"common_development":suite(),"authored_challenge":challenge(),"new_compositions":suite(20261227,1000)}
 out={"schema":"warpfield.v5.training.v1","sourceSha":a.training_source,"evaluationSourceSha":a.source_sha,"seed":a.seed,"training":training,"parameterCount":sum(x.numel() for x in model.parameters()),"validation":evaluate(model,val),"dataset":{"trainSha256":digest(rows),"valSha256":digest(val),"trainCount":len(rows),"valCount":len(val),"trainingAtoms":sum(len(v) for g in tr.values() for h in g for v in h),"fullExpandedAtoms":sum(len(v) for g in axes.values() for h in g for v in h)},"artifact":{"sha256":hashlib.sha256(raw).hexdigest(),"bytes":len(raw)},"optimizerCheckpoint":{"sha256":hashlib.sha256(ck.read_bytes()).hexdigest(),"bytes":ck.stat().st_size,"format":"torch.save"},"results":{}}
 for name,rs in sets.items():
  m,pred=evaluate(model,rs,True);out["results"][name]={"fixtureSha256":digest(rs),"metrics":m};print(json.dumps({"event":"evaluation","suite":name,"metrics":m}),flush=True)
  if name=="common_development":(root/"mission-fixture.json").write_text(json.dumps({"rows":rs,"predictions":pred},ensure_ascii=False,separators=(",",":"))+"\n")
 out["conventional"]=conventional(tr,a.teacher,sets);out["evaluationSeconds"]=time.monotonic()-start
 out["qualification"]="Recovered exact selected weights after NameError in conventional comparator, no additional training. Own-weight inference; training-only frozen E5. Known synthetic grammar distribution and agent-authored challenge, not independent human test. Log count copied. No promotion."
 (root/"training-receipt.json").write_text(json.dumps(out,indent=2)+"\n")
 print(json.dumps({"event":"terminal","results":out["results"],"conventional":out["conventional"],"artifact":out["artifact"]}),flush=True)
if __name__=="__main__":main()
