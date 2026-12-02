"""Channel-first 1x1 conv form of identical dense weights for batched ANE scheduling."""
import base64,json
from pathlib import Path
import numpy as np
import coremltools as ct
from coremltools.converters.mil import Builder as mb
from coremltools.converters.mil.mil import types
root=Path(__file__).resolve().parents[1]
a=json.loads((root/"src/lib/neural/weights.ts").read_text().removeprefix("export const weights = ").strip().removesuffix(";"))
B=128
def conv(x,name,relu=False,output=None):
 l=a["layers"][name];w=np.frombuffer(base64.b64decode(l["weight"]),dtype=np.int8).astype(np.float32).reshape(l["output"],l["input"],1,1)*l["scale"]
 b=np.asarray(l["bias"],dtype=np.float32)
 y=mb.conv(x=x,weight=w,bias=b,pad_type="valid",strides=[1,1],name=name)
 return mb.relu(x=y,name=output or name+"_relu") if relu else mb.identity(x=y,name=output or name+"_out")
@mb.program(input_specs=[mb.TensorSpec(shape=(1,a["layers"]["e1"]["input"],1,B),dtype=types.fp32)])
def encoder(x):
 h=conv(conv(x,"e1",True),"e2",True,"hidden")
 return h,conv(h,"action",False,"logits")
@mb.program(input_specs=[mb.TensorSpec(shape=(1,a["layers"]["d1"]["input"],1,B),dtype=types.fp32)])
def decoder(x):
 return conv(conv(x,"d1",True),"d2",False,"tokens")
for name,program in [("BatchEncoder",encoder),("BatchDecoder",decoder)]:
 model=ct.convert(program,convert_to="mlprogram",minimum_deployment_target=ct.target.macOS15,compute_precision=ct.precision.FLOAT16)
 model.short_description="Warpfield local neural v2, batch 128, channel-first 1x1 conv."
 model.save(str(root/"neural"/(name+".mlpackage")))
