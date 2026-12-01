"""Independent NumPy reference from serialized weights (not the training runtime)."""
from pathlib import Path
import base64, json, numpy as np
root=Path(__file__).resolve().parents[1]
a=json.loads((root/"src/lib/neural/weights.ts").read_text().removeprefix("export const weights = ").strip().removesuffix(";"))
p=root/"neural/training-receipt.json"; r=json.loads(p.read_text())
x=np.asarray(r["parity"]["features"],dtype=np.float32)
def linear(name,x):
 l=a["layers"][name];w=np.frombuffer(base64.b64decode(l["weight"]),dtype=np.int8).astype(np.float32).reshape(l["output"],l["input"])*l["scale"]
 return w@x+np.asarray(l["bias"],dtype=np.float32)
h=np.maximum(linear("e2",np.maximum(linear("e1",x),0)),0); logits=linear("action",h)
r["numpy_reference"]={"hidden":h.tolist(),"logits":logits.tolist(),"max_hidden_error_vs_mlx":float(np.max(np.abs(h-r["parity"]["hidden"]))),"max_logit_error_vs_mlx":float(np.max(np.abs(logits-r["parity"]["logits"])))}
r["validation_examples"]=2000
p.write_text(json.dumps(r,indent=2)+"\n")
print({k:v for k,v in r["numpy_reference"].items() if k.startswith("max")})
