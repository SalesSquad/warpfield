"""Research-only native ANE full dense-network inference. Reuses pinned GENESIS bridge.
All five matmuls dispatch through private ANE API. CPU preprocessing, bias/ReLU, grammar.
Compile once per layer, reuse for all batches. CPU reference independent of bridge.
"""
import base64, ctypes as c, hashlib, json, math, platform, sys, time
from pathlib import Path
import numpy as np
root=Path(__file__).resolve().parents[1]
weight_file=root/"src/lib/neural/weights.ts"
a=json.loads(weight_file.read_text().removeprefix("export const weights = ").strip().removesuffix(";"))
lib=c.CDLL(sys.argv[1]); ptr=c.c_void_p; size=c.c_size_t; i=c.c_int
for name,restype,args in [
("init",i,[]),("build_weight_blob",ptr,[ptr,i,i,c.POINTER(size)]),("free_blob",None,[ptr]),("compile",ptr,[c.c_char_p,size,ptr,size,i,c.POINTER(size),i,c.POINTER(size)]),("write_input",None,[ptr,i,ptr,size]),("eval",c.c_bool,[ptr]),("read_output",None,[ptr,i,ptr,size]),("free",None,[ptr])]:
 f=getattr(lib,"ane_bridge_"+name);f.restype=restype;f.argtypes=args
assert lib.ane_bridge_init()==0
B=64
def pad(n):return (n+31)//32*32
class Layer:
 def __init__(self,name):
  raw=a["layers"][name];self.name=name;self.ins=raw["input"];self.outs=raw["output"]
  self.I=pad(self.ins);self.O=pad(self.outs);self.calls=0
  self.w=np.frombuffer(base64.b64decode(raw["weight"]),np.int8).astype(np.float32).reshape(self.outs,self.ins)*raw["scale"]
  self.bias=np.asarray(raw["bias"],np.float32)
  w=np.zeros((self.O,self.I),np.float32);w[:self.outs,:self.ins]=self.w
  self.wref=self.w.astype(np.float16).astype(np.float32)
  mil=f"""program(1.3)
[buildInfo = dict<string, string>({{{{"coremlc-component-MIL","3510.2.1"}},{{"coremlc-version","3505.4.1"}},{{"coremltools-component-milinternal",""}},{{"coremltools-version","9.0"}}}})]
{{
 func main<ios18>(tensor<fp16,[1,{self.I},1,{B}]> x) {{
 string pt = const()[name=string("pt"), val=string("valid")];
 tensor<int32,[2]> st = const()[name=string("st"), val=tensor<int32,[2]>([1,1])];
 tensor<int32,[4]> pd = const()[name=string("pd"), val=tensor<int32,[4]>([0,0,0,0])];
 tensor<int32,[2]> dl = const()[name=string("dl"), val=tensor<int32,[2]>([1,1])];
 int32 gr = const()[name=string("gr"), val=int32(1)];
 tensor<fp16,[{self.O},{self.I},1,1]> w = const()[name=string("w"), val=tensor<fp16,[{self.O},{self.I},1,1]>(BLOBFILE(path=string("@model_path/weights/weight.bin"), offset=uint64(64)))];
 tensor<fp16,[1,{self.O},1,{B}]> y = conv(dilations=dl,groups=gr,pad=pd,pad_type=pt,strides=st,weight=w,x=x)[name=string("conv")];
 }} -> (y);
}}""".encode()
  n=size();blob=lib.ane_bridge_build_weight_blob(w.ctypes.data,self.O,self.I,c.byref(n))
  if not blob:raise RuntimeError(name+" blob")
  ins=size(2*self.I*B);outs=size(2*self.O*B);start=time.perf_counter()
  try:self.k=lib.ane_bridge_compile(mil,len(mil),blob,n,1,c.byref(ins),1,c.byref(outs))
  finally:lib.ane_bridge_free_blob(blob)
  self.compile_ms=(time.perf_counter()-start)*1000
  if not self.k:raise RuntimeError(name+" native compile/load")
  print(name,"compiled",self.compile_ms,flush=True,file=sys.stderr)
 def run(self,x):
  assert x.shape==(B,self.ins)
  z=np.zeros((self.I,B),np.float16);z[:self.ins,:]=x.T
  y=np.empty((self.O,B),np.float16)
  lib.ane_bridge_write_input(self.k,0,z.ctypes.data,z.nbytes)
  if not lib.ane_bridge_eval(self.k):raise RuntimeError(self.name+" dispatch failed")
  lib.ane_bridge_read_output(self.k,0,y.ctypes.data,y.nbytes);self.calls+=1
  return y[:self.outs].T.astype(np.float32)+self.bias
 def ref(self,x):return x.astype(np.float16).astype(np.float32)@self.wref.T+self.bias
 def close(self):
  if self.k:lib.ane_bridge_free(self.k);self.k=None
layers={}
try:
 for name in ("e1","e2","action","d1","d2"):layers[name]=Layer(name)
 fixture=json.loads((root/"neural/training-receipt.json").read_text())["parity"]["features"]
 rng=np.random.default_rng(20261201);xs=np.repeat(np.asarray(fixture,np.float32)[None,:],B,axis=0);xs[1:,:]+=rng.normal(0,.01,size=xs[1:].shape)
 def forward(x,method):
  run=lambda name,z:getattr(layers[name],method)(z)
  h=np.maximum(run("e2",np.maximum(run("e1",x),0)),0);logits=run("action",h)
  d=np.zeros((B,96+68+23),np.float32);d[:,:96]=h
  d[np.arange(B),96+np.arange(B)%68]=1;d[np.arange(B),164+np.arange(B)%23]=1
  tok=run("d2",np.maximum(run("d1",d),0))
  return logits,tok
 actual=forward(xs,"run");expected=forward(xs,"ref")
 rel=[float(np.linalg.norm(x-y)/max(np.linalg.norm(y),1e-8)) for x,y in zip(actual,expected)]
 action_match=float((actual[0].reshape(B,4,3).argmax(-1)==expected[0].reshape(B,4,3).argmax(-1)).mean())
 token_match=float((actual[1].argmax(1)==expected[1].argmax(1)).mean())
 def bench(method):
  t=time.perf_counter()
  for _ in range(30):forward(xs,method)
  return (time.perf_counter()-t)*1000/30
 am=bench("run");cm=bench("ref")
 result={"schema":"warpfield.ane.direct.v1","model_sha256":hashlib.sha256(weight_file.read_bytes()).hexdigest(),"bridge_pin":"4507615acc18f6b49d4c23deea40278e13cce7b8","bridge_sha256":hashlib.sha256(Path(sys.argv[1]).with_name("ane_bridge.m").read_bytes()).hexdigest(),"host":platform.machine(),"os":platform.mac_ver()[0],"batch":B,"layers":{n:{"compile_ms":l.compile_ms,"dispatches_accepted":l.calls,"input_padded":l.I,"output_padded":l.O} for n,l in layers.items()},"relative_l2":{"actions":rel[0],"decoder":rel[1]},"action_head_match":action_match,"token_top1_match":token_match,"ane_full_batch_ms":am,"numpy_cpu_full_batch_ms":cm,"pass":max(rel)<.01 and action_match>=.99 and token_match>=.95,"qualification":"Direct private ANE dispatch, no CPU matmul fallback; CPU feature extraction, bias/ReLU, grammar; synthetic perturbed fixture, not model quality or energy proof."}
 (root/"neural/ane-direct-receipt.json").write_text(json.dumps(result,indent=2)+"\n")
 print(json.dumps(result,indent=2));sys.exit(0 if result["pass"] else 1)
finally:
 for l in layers.values():l.close()
