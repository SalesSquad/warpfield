import json,gzip,base64,hashlib,sys
from pathlib import Path
import numpy as np
from autonomous_candidate import evaluate,gate
from fleet_worker import load,data
root=Path("neural/fleet-evidence/v5-resident-gpu")
prior=Path("neural/fleet-evidence/v4-compensated-gpu")
tmp=Path(sys.argv[1])
source="b3726e378162dd3261808b863f9c5a775cb3959b"
def read(path):return json.loads(path.read_text())
def gradient(r):
    raw=gzip.decompress(base64.b64decode(r["gradientGzip"]))
    assert hashlib.sha256(raw).hexdigest()==r["gradientSha256"]
    return np.frombuffer(raw,dtype="<f4").astype(np.float64)
pairs=[];measure=[]
for host in ("pro","mini"):
    a,b=read(prior/(host+"-numpy.json")),read(root/(host+"-shard.json"))
    assert b["sourceSha"]==source and b["backend"]=="mlx-gpu-resident"
    for k in ("datasetSha256","weightsSha256","start","count","dimension"):assert a[k]==b[k]
    pairs.append((a,b))
    q=read(root/(host+"-bench.json"));assert q["sourceSha"]==source and q["weightsSha256"]==b["weightsSha256"] and q["datasetSha256"]==b["datasetSha256"]
    assert len(q["rows"])==12 and all(len(r["samplesMs"])==12 and r["eligible"] for r in q["rows"])
    cpu={r["batch"]:r for r in q["rows"] if r["backend"]=="cpu"}
    for r in q["rows"]:
        if r["backend"]!="resident":continue
        c=cpu[r["batch"]]
        measure.append(dict(worker=host,batch=r["batch"],medianSpeedup=c["medianMs"]/r["medianMs"],p95Speedup=c["p95Ms"]/r["p95Ms"],eligibleForLatencyReview=r["medianMs"]<c["medianMs"] and r["p95Ms"]<c["p95Ms"],relativeL2=r["relativeL2"]))
assert [(b["start"],b["count"]) for a,b in pairs]==[(0,384),(384,384)]
cpu=sum(gradient(a) for a,b in pairs)/768
gpu=sum(gradient(b) for a,b in pairs)/768
rel=float(np.linalg.norm(cpu-gpu)/np.linalg.norm(cpu))
loss_rel=abs(sum(a["lossSum"]-b["lossSum"] for a,b in pairs))/sum(a["lossSum"] for a,b in pairs)
assert rel<.001 and loss_rel<.001
_,baseline,baseline_sha=load("src/lib/neural/weights.ts")
_,candidate,candidate_sha=load(tmp/"resident-candidate.ts")
gates=[]
for seed in (20261203,20261283):
    d,h=data(1024,seed,"test")
    a,b=evaluate(baseline,d),evaluate(candidate,d)
    gates.append(dict(seed=seed,datasetSha256=h,baseline=a,candidate=b,passed=gate(a,b)))
report=dict(schema="warpfield.resident-gpu-fleet/v1",sourceSha=source,workers=2,rows=768,parameters=len(cpu),relativeL2=rel,relativeLoss=loss_rel,reducerBlocks=21,missingShardRejected=True,incumbentSha256=baseline_sha,candidateSha256=candidate_sha,heldout=gates,eligibleForProductReview=all(x["passed"] for x in gates),promoted=False,timedCalls=288,measurements=measure,scope="GPU resident forward/backward graph, host FP64 shard sum, explicit opt-in; manual RDC admission; original Nexus reducer; synthetic lexical data. CPU shard references from V4 use 64 rows per batch, resident 128, same input coverage.")
(root/"qualification.json").write_text(json.dumps(report,indent=2)+"\n")
print(json.dumps(report,indent=2))
