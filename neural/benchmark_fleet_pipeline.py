"""Bounded paired fleet measurements; timing excludes model load and compilation."""
import argparse, json, statistics, time
from datetime import datetime, timezone
from pathlib import Path
import numpy as np
from fleet_worker import load,data,numpy_grad
from resident_gradient import ResidentGradient

def main():
    import mlx.core as mx
    ap=argparse.ArgumentParser()
    ap.add_argument("--weights",required=True);ap.add_argument("--source-sha",required=True)
    ap.add_argument("--worker",required=True);ap.add_argument("--out",required=True);a=ap.parse_args()
    _,p,weight_sha=load(a.weights);d,digest=data(768,20261281)
    n=128;batches=[tuple(x[i:i+n] for x in d) for i in range(0,768,n)]
    resident=ResidentGradient(p)
    def cpu(bs):
        loss=0.;g=np.zeros(sum(v.size for v in p.values()),np.float64)
        for b in bs:
            l,v=numpy_grad(p,b);loss+=l;g+=v
        return loss,g
    methods={"numpy":cpu,**{"resident-"+str(k):lambda bs,k=k:resident.accumulate(bs,k) for k in (1,2,4,8)}}
    ref_loss,ref=cpu(batches)
    rows=[]
    for f in methods.values():f(batches)
    raw={k:[] for k in methods};error={k:0. for k in methods};loss_error={k:0. for k in methods}
    for t in range(8):
        keys=list(methods);keys=keys[t%len(keys):]+keys[:t%len(keys)]
        for k in keys:
            start=time.perf_counter();loss,g=methods[k](batches);raw[k].append((time.perf_counter()-start)*1000)
            error[k]=max(error[k],float(np.linalg.norm(g-ref)/max(np.linalg.norm(ref),1e-12)))
            loss_error[k]=max(loss_error[k],abs(loss-ref_loss)/max(abs(ref_loss),1e-12))
    for k in methods:
        rows.append(dict(route=k,depth=int(k.split("-")[-1]) if k!="numpy" else 0,relativeL2=error[k],relativeLoss=loss_error[k],samplesMs=raw[k],medianMs=statistics.median(raw[k]),p95Ms=max(raw[k]),eligible=error[k]<.001 and loss_error[k]<.001))
    # Prefer depth one unless a deeper pipeline wins BOTH median and tail.
    serial=next(r for r in rows if r["depth"]==1)
    pool=[r for r in rows if r["eligible"] and (r["depth"]<=1 or (r["medianMs"]<serial["medianMs"] and r["p95Ms"]<serial["p95Ms"]))]
    base=next(r for r in rows if r["route"]=="numpy")
    pool=[r for r in pool if r["route"]=="numpy" or (r["medianMs"]<base["medianMs"] and r["p95Ms"]<base["p95Ms"])]
    chosen=min(pool,key=lambda r:(r["p95Ms"],r["medianMs"],r["route"]))
    # Individual quantum measurements (not extrapolated from full-shard averages).
    one=cpu if chosen["depth"]==0 else lambda bs:resident.accumulate(bs,chosen["depth"])
    qms=[]
    for b in batches:
        start=time.perf_counter();l,g=one([b]);qms.append((time.perf_counter()-start)*1000)
        rl,rg=cpu([b])
        if np.linalg.norm(g-rg)/max(np.linalg.norm(rg),1e-12)>=.001 or abs(l-rl)/max(abs(rl),1e-12)>=.001:
            raise RuntimeError("single-quantum qualification failed")
    result=dict(schema="warpfield.pipeline-profile/v1",sourceSha=a.source_sha,worker=a.worker,observedAt=datetime.now(timezone.utc).isoformat(),weightsSha256=weight_sha,datasetSha256=digest,seed=20261281,total=768,quantum=n,device=mx.device_info(),mlx=mx.__version__,numpy=np.__version__,rows=rows,chosen=chosen["route"],quantumMs=qms,scope="warmed compute only; 8 paired rotated full-round samples per route, six measured single quanta for selected route; no transfer, lease or deadline guarantee")
    Path(a.out).write_text(json.dumps(result,indent=2)+"\n")
    print(json.dumps({**result,"rows":[{k:v for k,v in row.items() if k!="samplesMs"} for row in rows]},indent=2))
if __name__=="__main__":main()
