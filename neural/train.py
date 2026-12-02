"""MLX training; shared deterministic corpus in corpus.py."""
import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim
from corpus import *
class Model(nn.Module):
 def __init__(self):
  super().__init__()
  self.e1=nn.Linear(F,128); self.e2=nn.Linear(128,96); self.action=nn.Linear(96,12)
  self.d1=nn.Linear(96+N+L,96); self.d2=nn.Linear(96,N)
 def encode(self,x):
  h=nn.relu(self.e2(nn.relu(self.e1(x))))
  return h,self.action(h)
 def decode(self,h,prev,positions):
  return self.d2(nn.relu(self.d1(mx.concatenate([h,prev,positions],axis=-1))))
 def __call__(self,x,prev):
  h,a=self.encode(x); B=x.shape[0]
  z=mx.broadcast_to(h[:,None,:],(B,L,96))
  p=(prev[:,:,None]==mx.arange(N)[None,None,:]).astype(mx.float32)
  pos=mx.broadcast_to(mx.eye(L)[None,:,:],(B,L,L))
  return a,self.decode(z,p,pos)
def loss(model,x,y,prev,target,mask):
 a,d=model(x,prev)
 al=sum(mx.sum(nn.losses.cross_entropy(a[:,3*i:3*i+3],y[:,i],reduction="none")*mask)/mx.maximum(mask.sum(),1) for i in range(4))/4
 valid=target>=0
 dl=mx.sum(nn.losses.cross_entropy(d,mx.maximum(target,0),reduction="none")*valid)/mx.maximum(valid.sum(),1)
 return al+dl
def metrics(a,d,Y,T,M):
 pred=np.stack([a[:,3*i:3*i+3].argmax(1) for i in range(4)],1)
 match=pred[M>0]==Y[M>0]
 return {"navigation_count":int(M.sum()),"action_accuracy":match.mean(axis=0).tolist(),"joint_xyz_mood":float(match[:,:3].all(1).mean()),"all_intents":float(match.all(1).mean()),"teacher_forced_token_accuracy":float((d.argmax(-1)[T>=0]==T[T>=0]).mean())}
def evaluate(model,data):
 X,Y,P,T,M=data; outs=[];ds=[]
 for i in range(0,len(X),256):
  a,d=model(mx.array(X[i:i+256]),mx.array(P[i:i+256]));mx.eval(a,d)
  outs.append(np.array(a));ds.append(np.array(d))
 return metrics(np.concatenate(outs),np.concatenate(ds),Y,T,M)
def export(model):
 layers={}
 for name in ("e1","e2","action","d1","d2"):
  layer=getattr(model,name); W=np.array(layer.weight); b=np.array(layer.bias)
  scale=float(np.max(np.abs(W))/127 or 1)
  q=np.round(W/scale).clip(-127,127).astype(np.int8)
  layers[name]={"input":W.shape[1],"output":W.shape[0],"scale":scale,"weight":base64.b64encode(q.tobytes()).decode(),"bias":b.tolist()}
  layer.weight=mx.array(q.astype(np.float32)*scale)
 return {"version":"warpfield-neural-v2","featureDim":D,"stateDim":S,"sequenceLength":L,"vocab":VOCAB,"adjectives":ADJ,"nouns":NOUN,"navLines":NAV_LINES,"emptyLogs":LOG_EMPTY,"fullLogs":LOG_FULL,"layers":layers}
def main():
 mx.random.seed(SEED); np.random.seed(SEED)
 print("device",mx.default_device(),"MLX",mx.__version__,flush=True)
 start=time.time()
 train=corpus(30000,SEED,"train"); val=corpus(2000,SEED+1,"train"); test=corpus(3000,SEED+2,"test")
 print("data ready",flush=True)
 model=Model(); opt=optim.Adam(learning_rate=0.003)
 vg=nn.value_and_grad(model,loss)
 rng=np.random.default_rng(SEED)
 for epoch in range(18):
  ls=[]
  for ix in np.array_split(rng.permutation(len(train[0])),math.ceil(len(train[0])/192)):
   batch=[mx.array(a[ix]) for a in train]
   l,g=vg(model,*batch);opt.update(model,g);mx.eval(model.parameters(),opt.state,l);ls.append(l.item())
  if epoch in (0,3,7,13,17): print("epoch",epoch+1,"loss",round(float(np.mean(ls)),5),flush=True)
 # strong conventional baseline: trained linear ridge on identical lexical features
 x,y,_,_,m=train; X=x[m>0]; labels=np.eye(3)[y[m>0]].reshape(-1,12)
 A=np.linalg.solve(X.T@X+np.eye(F)*0.1,X.T@labels)
 tx,ty,_,_,tm=test; logits=tx[tm>0]@A
 lp=np.stack([logits[:,3*i:3*i+3].argmax(1) for i in range(4)],1); lm=lp==ty[tm>0]
 pre=evaluate(model,test); artifact=export(model); post=evaluate(model,test)
 receipt={"schema":"warpfield.neural.training.v1","seed":SEED,"device":str(mx.default_device()),"mlx_version":mx.__version__,"train":30000,"validation":2000,"heldout":3000,"split":"v1 holdout folded into training; new BLIND phrase surfaces and frames; partial intents; synthetic data, not independent human evaluation","epochs":18,"parameter_count":sum(l["input"]*l["output"]+l["output"] for l in artifact["layers"].values()),"validation":evaluate(model,val),"heldout_float":pre,"heldout_int8_storage":post,"linear_ridge_baseline":{"joint_xyz_mood":float(lm[:,:3].all(1).mean()),"action_accuracy":lm.mean(0).tolist()},"seconds":time.time()-start}
 dest=ROOT/"src/lib/neural/weights.ts"; blob=json.dumps(artifact,separators=(",",":"),ensure_ascii=False)
 dest.write_text("export const weights = "+blob+";\n")
 # Explicit product examples are published as evaluation fixtures, not a claim of open-world coverage.
 probes=["take me left and up through icy blue","oikealle, nouse, violetti","straight and level, golden light","somewhere quiet and cold","veer right and drop altitude","vie minut vasemmalle päin"]
 px=np.stack([features(p,nav_state(0,0.5)) for p in probes]); ph,pa=model.encode(mx.array(px));mx.eval(ph,pa)
 receipt["probe_predictions"]=[{"prompt":p,"heads":[int(np.argmax(row[j:j+3])) for j in range(0,12,3)]} for p,row in zip(probes,np.array(pa))]
 # Fixed reference outputs for independent runtime parity, based on the quantized weights.
 receipt["parity"]={"features":px[0].tolist(),"hidden":np.array(ph)[0].tolist(),"logits":np.array(pa)[0].tolist()}
 receipt["weights_sha256"]=hashlib.sha256(dest.read_bytes()).hexdigest()
 (ROOT/"neural/training-receipt.json").write_text(json.dumps(receipt,indent=2)+"\n")
 print(json.dumps(receipt,indent=2),flush=True)
if __name__=="__main__":main()
