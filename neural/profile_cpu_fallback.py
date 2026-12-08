"""CPU-only profile for a bounded owner-admitted fallback, no MLX import."""
import argparse,json,time,statistics
from datetime import datetime,timezone
from pathlib import Path
import numpy as np
from fleet_worker import load,data,numpy_grad

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--weights",required=True);ap.add_argument("--source-sha",required=True)
    ap.add_argument("--worker",required=True);ap.add_argument("--out",required=True);a=ap.parse_args()
    _,p,h=load(a.weights);d,dh=data(768,20261281)
    batches=[tuple(x[i:i+64] for x in d) for i in range(0,768,64)]
    def run(bs):
        loss=0.;g=np.zeros(sum(v.size for v in p.values()),np.float64)
        for b in bs:
            l,v=numpy_grad(p,b);loss+=l;g+=v
        return loss,g
    ref=run(batches);samples=[]
    for i in range(8):
        t=time.perf_counter();loss,g=run(batches);samples.append((time.perf_counter()-t)*1000)
        if loss!=ref[0] or not np.array_equal(g,ref[1]):raise RuntimeError("CPU repeat mismatch")
    qms=[]
    for i in range(0,len(batches),2):
        t=time.perf_counter();l,g=run(batches[i:i+2]);qms.append((time.perf_counter()-t)*1000)
        if not np.isfinite(l) or not np.isfinite(g).all():raise RuntimeError("CPU nonfinite")
    result=dict(schema="warpfield.pipeline-profile/v1",sourceSha=a.source_sha,worker=a.worker,observedAt=datetime.now(timezone.utc).isoformat(),weightsSha256=h,datasetSha256=dh,seed=20261281,total=768,quantum=128,rows=[dict(route="numpy",depth=0,relativeL2=0.,relativeLoss=0.,samplesMs=samples,medianMs=statistics.median(samples),p95Ms=max(samples),eligible=True)],chosen="numpy",quantumMs=qms,scope="CPU-only two 64-row calls per quantum; warmed compute only; no MLX or GPU import, no transfer or lease")
    Path(a.out).write_text(json.dumps(result,indent=2)+"\n")
    print(json.dumps(result,indent=2))
if __name__=="__main__":main()
