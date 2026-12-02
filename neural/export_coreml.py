"""Export the exact browser weights into two public Core ML programs (no private APIs)."""
import base64, json
from pathlib import Path
import numpy as np
import coremltools as ct
from coremltools.converters.mil import Builder as mb
from coremltools.converters.mil.mil import types
root=Path(__file__).resolve().parents[1]
s=(root/"src/lib/neural/weights.ts").read_text()
a=json.loads(s.removeprefix("export const weights = ").strip().removesuffix(";"))
def lin(x,name,relu=False,output=None):
 l=a["layers"][name];w=np.frombuffer(base64.b64decode(l["weight"]),dtype=np.int8).astype(np.float32).reshape(l["output"],l["input"])*l["scale"]
 b=np.asarray(l["bias"],dtype=np.float32)
 y=mb.linear(x=x,weight=w,bias=b,name=name)
 return mb.relu(x=y,name=output or name+"_relu") if relu else mb.identity(x=y,name=output or name+"_out")
@mb.program(input_specs=[mb.TensorSpec(shape=(1,a["layers"]["e1"]["input"]),dtype=types.fp32)])
def encoder(x):
 h=lin(lin(x,"e1",True),"e2",True,"hidden")
 return h,lin(h,"action",False,"logits")
@mb.program(input_specs=[mb.TensorSpec(shape=(1,a["layers"]["d1"]["input"]),dtype=types.fp32)])
def decoder(x):
 return lin(lin(x,"d1",True),"d2",False,"tokens")
for name,program in [("Encoder",encoder),("Decoder",decoder)]:
 model=ct.convert(program,convert_to="mlprogram",minimum_deployment_target=ct.target.macOS15,compute_precision=ct.precision.FLOAT16)
 model.short_description="Warpfield local neural v2; exact int8-stored browser weights dequantized and compiled FP16."
 model.save(str(root/"neural"/(name+".mlpackage")))
 print(name, model.get_spec().description,flush=True)
