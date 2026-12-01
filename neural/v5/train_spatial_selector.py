"""Train an instance-conditioned spatial controller selector. Reuse V3 NumPy
full-gradient Net; all labels are actual simulated costs, not model guesses.
Train/validation/test seeds separate. Static baseline selects by validation cost.
"""
import argparse,hashlib,json,math,os,subprocess,time
from pathlib import Path
import numpy as np
from spatial_train import Net,encode
HERE=Path(__file__).resolve().parent
def sha(x):return hashlib.sha256(x).hexdigest()
def collect(wasm,seed,episodes):
 raw=subprocess.check_output(["node",str(HERE/"spatial_select.mjs"),"collect",wasm,str(seed),str(episodes)],timeout=1200)
 d=json.loads(raw);x=np.array([r["x"] for r in d["rows"]],np.float32);cost=np.array([[v["cost"] for v in r["outcomes"]] for r in d["rows"]],np.float32)
 return d,x,cost,sha(raw)
def score(cost,pred):
 chosen=cost[np.arange(len(cost)),pred];return float(chosen.mean())
def main():
 ap=argparse.ArgumentParser();ap.add_argument("--wasm",required=True);ap.add_argument("--source-sha",required=True);ap.add_argument("--out",required=True);ap.add_argument("--train-episodes",type=int,default=1024);ap.add_argument("--val-episodes",type=int,default=256);ap.add_argument("--epochs",type=int,default=240);a=ap.parse_args()
 start=time.monotonic();out=Path(a.out);out.mkdir(parents=True,exist_ok=True)
 d,x,c,train_hash=collect(a.wasm,20261231,a.train_episodes)
 print(json.dumps({"event":"train-data","episodes":len(x),"variants":len(d["variants"]),"simulatedControllerEpisodes":len(x)*len(d["variants"]),"seconds":time.monotonic()-start}),flush=True)
 v,vx,vc,val_hash=collect(a.wasm,20261232,a.val_episodes);assert v["variants"]==d["variants"] and v["wasmSha256"]==d["wasmSha256"]
 static=int(vc.mean(0).argmin());rng=np.random.default_rng(20261230);net=Net(x.shape[1],64,c.shape[1],rng)
 # Regress relative per-episode regret, minimizing sensitivity to distance scale.
 target=(c-c.min(1,keepdims=True))/100
 step=0;best=None
 for epoch in range(a.epochs):
  for ids in np.array_split(rng.permutation(len(x)),math.ceil(len(x)/64)):
   step+=1;loss=net.step(x[ids],target[ids],step,.0015)
  pred=net.forward(vx)[2].argmin(1);m=score(vc,pred)
  if best is None or m<best[0]:best=(m,{k:z.copy() for k,z in net.p.items()},epoch+1,step)
  if (epoch+1)%40==0:print(json.dumps({"event":"epoch","epoch":epoch+1,"loss":loss,"validationMeanCost":m,"staticValidationCost":float(vc[:,static].mean())}),flush=True)
 net.p=best[1]
 art={"schema":"warpfield.v5.spatial.selector.v1","sourceSha":a.source_sha,"wasmSha256":d["wasmSha256"],"variants":d["variants"],"staticIndex":static,"selector":{k:encode(z) for k,z in net.p.items()},"trainSeed":20261231,"validationSeed":20261232,"trainDataSha256":train_hash,"validationDataSha256":val_hash,"trainingEpisodes":len(x),"validationEpisodes":len(vx),"parameterCount":sum(z.size for z in net.p.values()),"bestEpoch":best[2],"optimizerSteps":step,"validation":{"originalMeanCost":float(vc[:,0].mean()),"staticMeanCost":float(vc[:,static].mean()),"learnedMeanCost":best[0],"oracleMeanCost":float(vc.min(1).mean())}}
 raw=json.dumps(art,separators=(",",":"),sort_keys=True).encode()+b"\n";(out/"selector.json").write_bytes(raw)
 print(json.dumps({"event":"terminal","artifactSha256":sha(raw),"artifactBytes":len(raw),"validation":art["validation"],"bestEpoch":best[2],"seconds":time.monotonic()-start}),flush=True)
if __name__=="__main__":main()
