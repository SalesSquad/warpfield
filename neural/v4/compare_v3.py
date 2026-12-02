"""Compare exact V3 checkpoints on the same V4 evaluation fixture."""
import argparse,json,sys,time
from types import SimpleNamespace
from pathlib import Path
from train_v3 import load,Torch,evaluate
def main():
 p=argparse.ArgumentParser();p.add_argument("--key",required=True);p.add_argument("--sha",required=True);p.add_argument("--rows",type=int,default=256);p.add_argument("--seed",type=int,default=20261209);p.add_argument("--out",required=True);a=p.parse_args()
 start=time.monotonic()
 meta,w,m,v=load(SimpleNamespace(store="s3",resume=a.key,resume_sha=a.sha,storage_python=sys.executable))
 model=Torch(meta["config"],w,m,v,"torch-cpu","fp32",2)
 del w,m,v
 print("loaded",meta["step"],meta["parameterCount"],flush=True)
 metric=evaluate(model,a.seed,a.rows,meta["config"]["context"])
 out={"schema":"warpfield.v3.common-eval.v1","checkpointSha256":a.sha,"checkpointStep":meta["step"],"parameters":meta["parameterCount"],"metrics":metric,"seconds":time.monotonic()-start,"qualification":"Original V3 code on common synthetic fixture, no live training mutation."}
 Path(a.out).write_text(json.dumps(out,indent=2)+"\n");print(json.dumps(out),flush=True)
if __name__=="__main__":main()
