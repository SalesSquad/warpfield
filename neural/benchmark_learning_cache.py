"""Matched repeated frozen-encoder benchmark; one-time binding excluded separately."""
import argparse,json,statistics,time
from pathlib import Path
import numpy as np
from fleet_worker import load,data
from learning_compiler import ActivationCache,BoundFeatures,ENCODER,fingerprint
def main():
    ap=argparse.ArgumentParser();ap.add_argument("--out",required=True);a=ap.parse_args()
    import subprocess
    source=subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip()
    _,p,h=load("src/lib/neural/weights.ts");d,dh=data(4096,20261301)
    x=d[0];t=time.perf_counter();b=BoundFeatures.from_array(x);bind=(time.perf_counter()-t)*1000
    c=ActivationCache(source,"benchmark");ref=c.encode(p,b)
    def dense():
        return np.maximum(np.maximum(x@p["e1.weight"].T+p["e1.bias"],0)@p["e2.weight"].T+p["e2.bias"],0)
    timings={"dense":[],"cache":[]}
    for i in range(12):
        methods=[("dense",dense),("cache",lambda:c.encode(p,b))]
        if i%2:methods.reverse()
        for k,f in methods:
            t=time.perf_counter();v=f();timings[k].append((time.perf_counter()-t)*1000)
            if not np.array_equal(v,ref):raise ValueError("activation parity")
    result=dict(sourceSha=source,weightsSha256=h,datasetSha256=dh,rows=len(x),exactValues=12*ref.size,bindMs=bind,cache=c.stats(),samplesMs=timings,medianMs={k:statistics.median(v) for k,v in timings.items()},scope="12 paired warmed repeated exact same input and encoder; immutable binding once, cache includes encoder fingerprint; not full training speedup")
    Path(a.out).write_text(json.dumps(result,indent=2)+"\n");print(json.dumps(result,indent=2))
if __name__=="__main__":main()
