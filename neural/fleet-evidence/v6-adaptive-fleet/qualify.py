import json,gzip,base64,hashlib,sys
from pathlib import Path
import numpy as np
from autonomous_candidate import evaluate,gate
from fleet_worker import load,data
root=Path("neural/fleet-evidence/v6-adaptive-fleet")
tmp=Path(sys.argv[1])
def read(k):return json.loads((root/(k+".json")).read_text())
def gradient(r):
    raw=gzip.decompress(base64.b64decode(r["gradientGzip"]))
    if hashlib.sha256(raw).hexdigest()!=r["gradientSha256"]:raise ValueError("gradient digest")
    v=np.frombuffer(raw,dtype="<f4").astype(np.float64)
    if len(v)!=170928 or not np.isfinite(v).all():raise ValueError("gradient shape")
    return v
plan=read("plan");manifest=plan["advice"]["manifest"]
ref=read("full-cpu");parts=[read(s["worker"]+"-shard") for s in manifest["shards"]]
for s,r in zip(manifest["shards"],parts):
    for k in ("id","worker","start","count"):
        if r[k]!=s[k]:raise ValueError("partition binding")
    for k in ("sourceSha","datasetSha256","weightsSha256","work","step"):
        if r[k]!=manifest[k] or ref[k]!=manifest[k]:raise ValueError("source binding")
    route=plan["routes"][s["worker"]]
    if r["backend"]!=route["backend"]:raise ValueError("backend binding")
    if route["backend"]=="mlx-gpu-resident" and (r["residentDepth"]!=route["residentDepth"] or r["residentBatch"]!=128):raise ValueError("pipeline binding")
if sum(r["count"] for r in parts)!=768 or ref["count"]!=768 or ref["start"]!=0 or ref["backend"]!="numpy":raise ValueError("reference coverage")
g=sum(gradient(r) for r in parts)/768
oracle=gradient(ref)/768
rel=float(np.linalg.norm(g-oracle)/max(np.linalg.norm(oracle),1e-12))
loss_rel=abs(sum(r["lossSum"] for r in parts)-ref["lossSum"])/abs(ref["lossSum"])
if not rel<.001 or not loss_rel<.001:raise RuntimeError("aggregate numerical refusal")
_,baseline,h=load("src/lib/neural/weights.ts")
_,candidate,ch=load(tmp/"v6-candidate.ts")
gates=[]
for seed in (20261203,20261283):
    d,dh=data(1024,seed,"test")
    a,b=evaluate(baseline,d),evaluate(candidate,d)
    gates.append(dict(seed=seed,datasetSha256=dh,baseline=a,candidate=b,passed=gate(a,b)))
report=dict(schema="warpfield.adaptive-fleet-qualification/v1",sourceSha=manifest["sourceSha"],rows=768,parameters=len(g),relativeL2=rel,relativeLoss=loss_rel,reducerBlocks=21,missingShardRejected=True,incumbentSha256=h,candidateSha256=ch,heldout=gates,eligibleForProductReview=all(x["passed"] for x in gates),promoted=False,planned=plan["advice"]["assignments"],actual=[dict(worker=r["worker"],backend=r["backend"],count=r["count"],computeMs=r["computeMs"]) for r in parts],scope="Original Nexus advisory and manually admitted actual RDC worker calls, CPU full-round reference on Pro; no live Conductor lease, no UpCloud or independent Linux model execution. Synthetic data, no production deployment.")
(root/"qualification.json").write_text(json.dumps(report,indent=2)+"\n")
print(json.dumps(report,indent=2))
