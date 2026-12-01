"""Scoped checkpoint bridge using existing owner UpCloud storage; no new service.
Bytes are streamed over stdin/stdout, secrets remain in original host's credential route.
"""
import argparse, hashlib, io, json, os, platform, re, subprocess, sys
from pathlib import Path
BUCKET="claude-fleet-data"
PREFIX="warpfield/neural-campaign-20261201/"
def client():
 import boto3
 from botocore.config import Config
 if platform.system()=="Darwin":
  raw=subprocess.run(["security","find-generic-password","-a","claude","-s","claude-s3-mbp-archive","-w"],check=True,capture_output=True,text=True,timeout=20).stdout
  env=json.loads(raw);endpoint,key,secret=env["endpoint"],env["id"],env["secret"]
 else:
  path=Path.home()/"s3.env";env=dict(line.strip().split("=",1) for line in path.read_text().splitlines() if "=" in line)
  endpoint,key,secret=env["S3_ENDPOINT"],env["S3_KEY"],env["S3_SECRET"]
 return boto3.client("s3",endpoint_url=endpoint,aws_access_key_id=key,aws_secret_access_key=secret,region_name="europe-1",config=Config(request_checksum_calculation="when_required",response_checksum_validation="when_required",connect_timeout=15,read_timeout=90,retries={"max_attempts":3}))
def check_key(key):
 if not key.startswith(PREFIX) or not re.fullmatch(r"[a-zA-Z0-9_./-]{1,240}",key) or ".." in key:raise ValueError("outside campaign scope")
def run():
 p=argparse.ArgumentParser();p.add_argument("op",choices=["probe","put","get"]);p.add_argument("--lane");p.add_argument("--step",type=int,default=0);p.add_argument("--kind",default="checkpoint");p.add_argument("--key");p.add_argument("--sha");a=p.parse_args()
 c=client()
 if a.op=="probe":
  r=c.list_objects_v2(Bucket=BUCKET,Prefix=PREFIX,MaxKeys=1);print(json.dumps({"ok":True,"bucket":BUCKET,"prefix":PREFIX,"existing":r.get("KeyCount",0)}));return
 if a.op=="put":
  if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}",a.lane or "") or a.kind not in ("checkpoint","receipt"):raise ValueError("lane/kind")
  raw=sys.stdin.buffer.read(800_000_001)
  if len(raw)>800_000_000 or not raw:raise ValueError("checkpoint cap")
  digest=hashlib.sha256(raw).hexdigest();key=f"{PREFIX}{a.lane}/{a.kind}-{a.step:07d}-{digest}.{'npz' if a.kind=='checkpoint' else 'json'}";check_key(key)
  c.upload_fileobj(io.BytesIO(raw),BUCKET,key,ExtraArgs={"Metadata":{"sha256":digest}})
  h=c.head_object(Bucket=BUCKET,Key=key);assert h["ContentLength"]==len(raw) and h["Metadata"].get("sha256")==digest
  # Read back every byte, not only provider metadata.
  stream=c.get_object(Bucket=BUCKET,Key=key)["Body"];v=hashlib.sha256();n=0
  for chunk in stream.iter_chunks(chunk_size=4*1024*1024):
   n+=len(chunk);v.update(chunk)
  assert n==len(raw) and v.hexdigest()==digest
  print(json.dumps({"ok":True,"bucket":BUCKET,"key":key,"sha256":digest,"bytes":n,"readbackVerified":True}));return
 check_key(a.key or "")
 raw=c.get_object(Bucket=BUCKET,Key=a.key)["Body"].read()
 if hashlib.sha256(raw).hexdigest()!=a.sha:raise ValueError("checkpoint hash mismatch")
 sys.stdout.buffer.write(raw)
if __name__=="__main__":run()
