"""Warpfield: train a local structured language model on MLX, export quantized browser weights.
Synthetic flight corpus, independent template holdout, linear baseline, deterministic seeds.
No remote model, no dataset download. The decoder uses copied fact slots, never fabricated visits.
"""
import base64, json, math, random, re, time, hashlib
from pathlib import Path
import numpy as np
import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim

ROOT=Path(__file__).resolve().parents[1]
SEED=20261201
D=1024
# shared lexical roots; held-out phrases and compositions are never in training.
AXES=[
[["left","turn left","head west","port side","vasemmalle","käänny vasempaan","länteen"],
 ["straight","keep course","ahead","hold heading","suoraan","jatka eteenpäin","pidä suunta"],
 ["right","turn right","head east","starboard","oikealle","käänny oikeaan","itään"]],
[["down","descend","pitch down","lower","alas","laskeudu","etelään"],
 ["level","keep level","no climb","flat trajectory","vaakasuoraan","pidä korkeus","tasainen lento"],
 ["up","climb","pitch up","higher","ylös","nouse","pohjoiseen"]],
[["amber","warm","golden","sunlit","copper","lämmin","kultainen","meripihka"],
 ["ice","cold","frost","blue","glacial","jäinen","kylmä","sininen"],
 ["violet","purple","amethyst","indigo","lavender","violetti","purppura","liila"]]]
# held-out surface forms; stems/some vocabulary overlap, combinations and sentence frames differ.
HOLD=[
[["leftward","westward","to port","vasempaan","länsisuuntaan"],
 ["straight ahead","maintain course","no turn","suoraan eteen","nykyinen suunta"],
 ["rightward","eastward","to starboard","oikeaan","itäsuuntaan"]],
[["descending","downward","lower the nose","alaspäin","laske alemmas"],
 ["level flight","stay flat","no ascent","samalla korkeudella","pidä lentokorkeus"],
 ["upward","ascending","raise the nose","ylöspäin","nouse korkeammalle"]],
[["gold","sun-warmed","copper glow","kullanvärinen","lämpimään"],
 ["icy","frosted","cold blue","jäähän","kylmään"],
 ["violet glow","purple haze","amethyst light","violettiin","purppuraan"]]]
STYLES=[["quiet","calm","gentle","peaceful","rauhallinen","hiljainen"],["bold","fast","dramatic","adventure","rohkea","vauhdikas"],["mysterious","strange","unknown","curious","salaperäinen","tuntematon"]]
STYLE_HOLD=[["quietly","calmer","peace","hiljaisesti"],["boldly","adventurous","faster","seikkailu"],["mystery","stranger","curiosity","salaperäisesti"]]
# First lexical holdout is now development data; the next blind surface is new.
BLIND=[
[["veer left","westbound","portward","vasemmalle päin","länteen päin"],
 ["straight on","hold current heading","continue straight","jatka suoraan","eteenpäin"],
 ["veer right","eastbound","starboard side","oikealle päin","itään päin"]],
[["head downward","drop altitude","descend lower","laske alaspäin","alas päin"],
 ["stay level","maintain altitude","keep height","jatka vaakasuoraan","samalla korkeudella"],
 ["rise upward","climb higher","ascend up","nouse ylöspäin","ylös päin"]],
[["golden light","amber-colored","warm glow","kultaan","lämmin valo"],
 ["ice blue","icy frost","cold light","jäisen sininen","kylmä valo"],
 ["purple light","violet-colored","indigo haze","liilan sävyinen","violetti valo"]]]
STYLE_BLIND=[["calmly","quiet passage","gentle flight","hiljainen lento"],["bold journey","fast flight","dramatic course","rohkea lento"],["mysterious passage","curious journey","strange skies","salaperäinen lento"]]
ADJ=[["Amber","Golden","Cinder","Copper"],["Frost","Glacial","Silver","Azure"],["Violet","Amethyst","Indigo","Twilight"]]
NOUN=["Meridian","Reach","Horizon","Passage","Halo","Drift","Lantern","Veil"]
NAV_LINES=[
["Course set for {sector} .","Proceeding toward {sector} .","Flight path plotted for {sector} ."],
["Ready for {sector} .","Engaging a course toward {sector} .","Navigation targets {sector} ."],
["Charting a passage toward {sector} .","A new heading leads toward {sector} .","Setting course for {sector} ."]]
LOG_EMPTY=["Flight recorded . No named sectors reached .","The flight trace is recorded . No sector arrivals ."]
LOG_FULL=[
"Flight recorded {count} sector arrivals . Recent sectors : {places} .",
"Confirmed arrivals : {count} . Latest recorded sectors : {places} .",
"The chart contains {count} recorded arrivals . Recent course : {places} .",
"Recorded sector visits : {count} . Latest entries : {places} ."]
def words(s): return s.split()
def nav_sequences(mood):
 return [words(a+" "+n+" | "+line) for a in ADJ[mood] for n in NOUN for group in NAV_LINES for line in group]
LOG_SEQS=[words(s) for s in LOG_EMPTY+LOG_FULL]
VOCAB=["<bos>","<eos>"]+sorted(set(t for m in range(3) for seq in nav_sequences(m) for t in seq)|set(t for seq in LOG_SEQS for t in seq))
TOK={s:i for i,s in enumerate(VOCAB)}
L=23
N=len(VOCAB)
S=12
F=D+S
def fnv(s):
 h=2166136261
 # corpus is BMP; JS iterates codepoints and charCodeAt(0), mirror UTF-16 first unit
 for c in s:
  h=((h^(ord(c) if ord(c)<65536 else 0xd800+((ord(c)-65536)>>10)))*16777619)&0xffffffff
 return h
def features(text,state):
 x=np.zeros(F,dtype=np.float32)
 text=" ".join(text.lower().split())[:140]
 for w in re.findall(r"[^\W_]+",text,re.UNICODE):
  w="^"+w+"$"
  for n in (2,3,4):
   for j in range(len(w)-n+1):
    h=fnv(w[j:j+n]); x[h%D]+=1 if (h>>31)==0 else -1
 norm=np.linalg.norm(x[:D])
 if norm: x[:D]/=norm
 x[D:]=state
 return x
def nav_state(heading,warp):return [0,math.sin(heading),math.cos(heading),warp/8,0,0,0,0,0,0,0,0]
def log_state(count,hist,transitions,last):
 return [1,0,0,0,count/24,*[v/max(1,count) for v in hist],transitions/24,*[float(last==i) for i in range(3)]]
def sample(r,split):
 if r.random()<.30:
  c=r.randrange(25); ms=[r.randrange(3) for _ in range(c)]
  hist=[ms.count(i) for i in range(3)]; trans=sum(a!=b for a,b in zip(ms,ms[1:]))
  state=log_state(c,hist,trans,ms[-1] if ms else -1)
  seq=words(LOG_EMPTY[0 if trans==0 else 1] if not c else LOG_FULL[min(3,(c>4)+(c>12)+(trans>5))])
  return features("",state),[1,1,0,0],seq,0
 a,b,m,t=[r.randrange(3) for _ in range(4)]
 heading=r.uniform(-math.pi,math.pi); warp=r.uniform(0,8)
 if split=="train":
  pools=[[a+b for a,b in zip(old,new)] for old,new in zip(AXES,HOLD)]
  sty=[a+b for a,b in zip(STYLES,STYLE_HOLD)]
 else:
  pools=BLIND;sty=STYLE_BLIND
 # Missing intent means neutral direction, default amber and calm.
 values=[a,b,m,t]; defaults=[1,1,0,0]; parts=[]
 for i,pool in enumerate([*pools,sty]):
  if r.random()<.30:
   values[i]=defaults[i]
  else:
   parts.append(r.choice(pool[values[i]]))
 a,b,m,t=values
 if not parts: parts=[r.choice(["surprise me","somewhere new","choose a course","vie minut jonnekin"])]
 r.shuffle(parts)
 frame=r.choice(["Please {x}","Take me {x}","I want {x}","Lennä {x}","Show me {x}","{x}","Fly {x}","Let's go {x}","Could we go {x}?","Plot a route: {x}","Etsitään {x}","A course with {x}"]) if split=="train" else r.choice(["I'd like a flight {x}","Navigation request: {x}","Voisimmeko lentää {x}?","Guide the ship {x}"])
 text=frame.format(x=", ".join(parts))
 # fixed target mapping makes generation learnable but diverse and state conditioned
 adjective=ADJ[m][(t+int(warp>4))%4]
 noun=NOUN[(a*3+b+t+int(heading>0))%len(NOUN)]
 line=NAV_LINES[t][(a+b)%3]
 seq=words(adjective+" "+noun+" | "+line)
 return features(text,nav_state(heading,warp)),[a,b,m,t],seq,1
def corpus(n,seed,split):
 r=random.Random(seed); rows=[sample(r,split) for _ in range(n)]
 X=np.stack([a[0] for a in rows]); Y=np.array([a[1] for a in rows],np.int32)
 prev=np.zeros((n,L),np.int32); target=np.full((n,L),-1,np.int32)
 for i,(_,_,seq,_) in enumerate(rows):
  ids=[TOK[t] for t in seq]+[1]; assert len(ids)<=L
  prev[i,:len(ids)]=[0]+ids[:-1]; target[i,:len(ids)]=ids
 return X,Y,prev,target,np.array([a[3] for a in rows],np.float32)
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
