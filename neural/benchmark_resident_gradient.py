"""Source-bound paired CPU / compensated / resident GPU comparison."""
import argparse, hashlib, json, statistics, subprocess, time
from pathlib import Path
import numpy as np
from fleet_worker import load,data,numpy_grad,compensated_mlx_grad
from resident_gradient import ResidentGradient

def main():
    import mlx.core as mx
    ap=argparse.ArgumentParser()
    ap.add_argument("--weights",required=True);ap.add_argument("--source-sha",required=True)
    ap.add_argument("--out",required=True);a=ap.parse_args()
    _,p,weight_sha=load(a.weights);d,digest=data(768,20261281)
    resident=ResidentGradient(p)
    methods={"cpu":lambda b:numpy_grad(p,b),"compensated":lambda b:compensated_mlx_grad(p,b),"resident":resident}
    rows=[]
    for n in (32,64,128,256):
        timings={k:[] for k in methods};max_error={k:0. for k in methods};max_loss={k:0. for k in methods}
        batches=[tuple(v[i:i+n] for v in d) for i in range(0,768,n)]
        for b in batches[:2]:
            for fn in methods.values():fn(b)
        for trial in range(12):
            b=batches[trial%len(batches)];loss,g=numpy_grad(p,b)
            keys=list(methods);keys=keys[trial%3:]+keys[:trial%3]
            for k in keys:
                t=time.perf_counter();l,v=methods[k](b);timings[k].append((time.perf_counter()-t)*1000)
                max_error[k]=max(max_error[k],float(np.linalg.norm(v.astype(np.float64)-g)/max(np.linalg.norm(g),1e-12)))
                max_loss[k]=max(max_loss[k],abs(l-loss)/max(abs(loss),1e-12))
        for k in methods:
            s=sorted(timings[k])
            rows.append(dict(batch=n,backend=k,relativeL2=max_error[k],relativeLoss=max_loss[k],medianMs=statistics.median(s),p95Ms=s[-1],samplesMs=timings[k],eligible=max_error[k]<.001 and max_loss[k]<.001))
    result=dict(sourceSha=a.source_sha,weightsSha256=weight_sha,datasetSha256=digest,device=mx.device_info(),mlx=mx.__version__,numpy=np.__version__,rows=rows,scope="Warmed single gradient incl input validation/uploads and final readback; paired rotated order, original synthetic corpus, excludes compilation and model load; max of 12 is nearest-rank p95.")
    Path(a.out).write_text(json.dumps(result,indent=2)+"\n")
    print(json.dumps({**result,"rows":[{k:v for k,v in row.items() if k!="samplesMs"} for row in rows]},indent=2))
if __name__=="__main__":main()
