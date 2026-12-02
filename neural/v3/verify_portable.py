import json,sys,math,time
from types import SimpleNamespace
import numpy as np
from train_v3 import load,MLX,Torch,batch
key,sha,backend,storage_python=sys.argv[1:5]
a=SimpleNamespace(store="s3",resume=key,resume_sha=sha,storage_python=storage_python)
t=time.monotonic();meta,p,m,v=load(a);count=sum(x.size for x in p.values());assert all(x.dtype==np.float32 and np.isfinite(x).all() for d in (p,m,v) for x in d.values())
c=meta["config"]
b=MLX(c,p,m,v,backend,"fp32") if backend.startswith("mlx") else Torch(c,p,m,v,backend,"fp32",2)
del p,m,v
x,y,w,_=batch(meta["seed"],meta["step"],meta["batch"],"train",c["context"])
step=meta["step"]+1
lr=meta["lr"]*min(1,step/100)*(.1+.9*(1+math.cos(math.pi*min(step/meta["steps"],1)))/2)
loss,n=b.step(x,y,w,step,lr)
assert math.isfinite(loss) and math.isfinite(n)
print(json.dumps({"schema":"warpfield.v3.cross-host-resume.v1","sourceSha":meta["sourceSha"],"checkpointSha256":sha,"originalBackend":meta["backend"],"verificationBackend":backend,"parameterCount":count,"checkpointStep":meta["step"],"actualNextOptimizerStep":step,"loss":loss,"gradientNorm":n,"inputRows":len(x),"seconds":time.monotonic()-t,"candidateStored":False,"qualification":"Restored exact FP32 weights and Adam moments; ran one finite optimizer step without changing the original lane. Not bit-exact cross-backend parity."}),flush=True)
