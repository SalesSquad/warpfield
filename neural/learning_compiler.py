"""Source-bound frozen-encoder learning compiler. Research candidates only."""
import argparse,base64,copy,hashlib,json,math,random,subprocess,time
from pathlib import Path
from dataclasses import dataclass
import numpy as np
from corpus import AXES,HOLD,STYLES,STYLE_HOLD,features,nav_state,F
from fleet_worker import load,data,forward
from autonomous_candidate import evaluate,gate

ROOT=Path(__file__).resolve().parents[1]
ACCEPTED=ROOT/"src/lib/neural/weights.ts"
TRAIN_SEED=20261301
# These authored synthetic phrases are disjoint from the historical corpus's
# exact strings; shared stems are intentional. Never call this human holdout.
DEV=[
 [["bank to the left","vasen kaarros"],["keep the present direction","ei sivukäännöstä"],["bank to the right","oikea kaarros"]],
 [["lose some height","pudota korkeutta"],["hold altitude steady","älä muuta korkeutta"],["gain some height","lisää korkeutta"]],
 [["amber radiance","kultainen hohde"],["frozen cyan","kylmä turkoosi"],["violet radiance","purppurainen hohde"]],
 [["gentle cruising","lempeä matka"],["brisk cruising","reipas matka"],["enigmatic cruising","arvoituksellinen matka"]]]
FINAL=[
 [["arc leftward","kaartos vasemmalle"],["preserve our bearing","suuntakulma ennallaan"],["arc rightward","kaartos oikealle"]],
 [["reduce our elevation","alenna lentokorkeutta"],["preserve our elevation","lentokorkeus ennallaan"],["increase our elevation","korota lentokorkeutta"]],
 [["honey-colored sky","hunajainen sävy"],["frost-colored sky","huurteinen sävy"],["lavender-colored sky","laventelinen sävy"]],
 [["a restful voyage","tyyni taival"],["an energetic voyage","tarmokas taival"],["an enigmatic voyage","arvoituksellinen taival"]]]
ENCODER=("e1.weight","e1.bias","e2.weight","e2.bias")
def sha(x):return hashlib.sha256(x).hexdigest()
def fingerprint(arrays):
    h=hashlib.sha256()
    for a in arrays:
        a=np.ascontiguousarray(a)
        h.update(str(a.shape).encode()+b"|"+a.dtype.str.encode()+b"|"+a.tobytes())
    return h.hexdigest()
@dataclass(frozen=True,slots=True)
class BoundFeatures:
    """Immutable bytes; hash once, never trust mutable caller arrays."""
    shape: tuple
    payload: bytes
    digest: str
    @classmethod
    def from_array(cls,x):
        if x.ndim!=2 or x.shape[1]!=F or x.dtype!=np.float32 or not np.isfinite(x).all():
            raise ValueError("invalid input")
        raw=np.ascontiguousarray(x).tobytes()
        return cls(x.shape,raw,sha(str(x.shape).encode()+b"|"+raw))
    def __post_init__(self):
        if not isinstance(self.payload,bytes) or not isinstance(self.shape,tuple) or len(self.shape)!=2 or self.shape[1]!=F or self.shape[0]<0 or len(self.payload)!=4*self.shape[0]*F or self.digest!=sha(str(self.shape).encode()+b"|"+self.payload):
            raise ValueError("invalid bound features")
        if not np.isfinite(self.array()).all():raise ValueError("nonfinite bound features")
    def array(self):return np.frombuffer(self.payload,dtype=np.float32).reshape(self.shape)

class ActivationCache:
    """Bounded single-scope cache; identities bind source, exact arrays and input."""
    def __init__(self,source,scope,max_bytes=16*1024*1024):
        if len(source)!=40 or any(c not in "0123456789abcdef" for c in source) or not scope or max_bytes<1:raise ValueError("identity")
        self.source=source;self.scope=scope;self.max_bytes=max_bytes
        self.entries={};self.bytes=0;self.hits=0;self.misses=0;self.rows_computed=0;self.rows_reused=0
    def encode(self,p,x):
        bound=x if isinstance(x,BoundFeatures) else BoundFeatures.from_array(x)
        x=bound.array()
        if any(not np.isfinite(p[k]).all() for k in ENCODER):raise ValueError("invalid encoder")
        key=(self.source,self.scope,fingerprint([p[k] for k in ENCODER]),bound.digest)
        if key in self.entries:
            self.hits+=1;self.rows_reused+=len(x);return self.entries[key]
        h=np.maximum(np.maximum(x@p["e1.weight"].T+p["e1.bias"],0)@p["e2.weight"].T+p["e2.bias"],0)
        if not np.isfinite(h).all():raise ValueError("invalid activation")
        h=np.frombuffer(h.tobytes(),dtype=h.dtype).reshape(h.shape)
        self.misses+=1;self.rows_computed+=len(x)
        if h.nbytes<=self.max_bytes:
            while self.bytes+h.nbytes>self.max_bytes:
                _,v=self.entries.popitem();self.bytes-=v.nbytes
            self.entries[key]=h;self.bytes+=h.nbytes
        return h
    def stats(self):return {k:getattr(self,k) for k in ("hits","misses","rows_computed","rows_reused","bytes")}
def paired(n,seed,pools,frames):
    """Same state and other clauses; exactly one intent axis changes."""
    r=random.Random(seed); xs=[];ys=[];axes=[]
    for i in range(n):
        axis=i%4;v=[r.randrange(3) for _ in range(4)]
        u=v.copy();u[axis]=(v[axis]+r.randrange(1,3))%3
        state=nav_state(r.uniform(-math.pi,math.pi),r.uniform(0,8))
        parts=[r.choice(pools[j][v[j]]) for j in range(4)]
        alternate=parts.copy();alternate[axis]=r.choice(pools[axis][u[axis]])
        order=list(range(4));r.shuffle(order);frame=r.choice(frames)
        for z,labels in ((parts,v),(alternate,u)):
            text=frame.format(", ".join(z[j] for j in order))
            xs.append(features(text,state));ys.append(labels)
        axes.append(axis)
    return np.stack(xs),np.asarray(ys,np.int32),np.asarray(axes,np.int32)
def logits(h,w,b):return (h@w.T+b).reshape(-1,4,3)
def head_metrics(h,y,w,b):
    z=logits(h,w,b);pred=z.argmax(-1);same=pred==y
    v=z-z.max(-1,keepdims=True)
    loss=float((np.log(np.exp(v).sum(-1))-np.take_along_axis(v,y[...,None],-1)[...,0]).mean())
    return dict(rows=len(y),joint=float(same[:,:3].all(1).mean()),allIntents=float(same.all(1).mean()),axes=same.mean(0).tolist(),loss=loss)
def pair_metrics(h,y,axis,w,b):
    result=head_metrics(h,y,w,b);pred=logits(h,w,b).argmax(-1).reshape(-1,2,4);labels=y.reshape(-1,2,4)
    changed=(pred==labels).all(1)
    result["counterfactualAccuracy"]=float(changed[np.arange(len(axis)),axis].mean())
    result["pairExact"]=float((pred==labels).all((1,2)).mean())
    return result
def hardness(h,y,w,b):
    z=logits(h,w,b);actual=np.take_along_axis(z,y[...,None],-1)[...,0]
    other=z.copy();np.put_along_axis(other,y[...,None],-np.inf,-1)
    return (other.max(-1)-actual).max(-1)
def train(h,y,p,lr,mode,seed,steps=96,batch=128):
    w=p["action.weight"].copy();b=p["action.bias"].copy();rng=np.random.default_rng(seed)
    v=np.zeros_like(w);vb=np.zeros_like(b)
    rows=0;hard_rows=0
    for i in range(steps):
        if mode=="hard":
            # 50% uniform replay plus 50% error/margin-ranked candidates.
            pool=rng.integers(len(y),size=batch*2)
            rank=hardness(h[pool],y[pool],w,b)
            idx=np.concatenate((rng.integers(len(y),size=batch//2),pool[np.argsort(-rank,kind="stable")[:batch//2]]))
            hard_rows+=batch//2
        else:idx=rng.integers(len(y),size=batch)
        x=h[idx];labels=y[idx];z=logits(x,w,b)
        z=z-z.max(-1,keepdims=True);e=np.exp(z);g=e/e.sum(-1,keepdims=True)
        g-=np.eye(3,dtype=np.float32)[labels]
        g=g.reshape(-1,12)/np.float32(batch*4)
        v=np.float32(.9)*v+g.T@x;vb=np.float32(.9)*vb+g.sum(0)
        w-=np.float32(lr)*v;b-=np.float32(lr)*vb
        rows+=len(idx)
    if not np.isfinite(w).all() or not np.isfinite(b).all():raise ValueError("nonfinite candidate")
    return w,b,{"trainingRows":rows,"hardRows":hard_rows}
def export(artifact,p,w,b):
    a=copy.deepcopy(artifact);l=a["layers"]["action"]
    scale=float(np.max(np.abs(w))/127) or 1.
    q=np.round(w/scale).clip(-127,127).astype(np.int8)
    l["weight"]=base64.b64encode(q.tobytes()).decode();l["scale"]=scale;l["bias"]=b.tolist()
    a["version"]="warpfield-learning-compiler-v1-candidate"
    raw=("export const weights = "+json.dumps(a,separators=(",",":"),ensure_ascii=False)+";\n").encode()
    serving={**p,"action.weight":q.astype(np.float32)*np.float32(scale),"action.bias":b.copy()}
    return raw,serving
def main():
    ap=argparse.ArgumentParser();ap.add_argument("--out",required=True);a=ap.parse_args()
    out=Path(a.out).resolve()
    if out==ROOT or ROOT in out.parents:raise ValueError("candidate output outside checkout required")
    out.mkdir(parents=True,exist_ok=False)
    source=subprocess.check_output(["git","rev-parse","HEAD"],cwd=ROOT,text=True).strip()
    artifact,p0,h0=load(ACCEPTED)
    if sha(subprocess.check_output(["git","show","HEAD:src/lib/neural/weights.ts"],cwd=ROOT))!=h0:raise ValueError("source binding")
    cache=ActivationCache(source,"warpfield-research-v1")
    training,train_hash=data(4096,TRAIN_SEED,"train")
    train_mask=training[4]>0
    pools=[[a+b for a,b in zip(old,new)] for old,new in zip([*AXES,STYLES],[*HOLD,STYLE_HOLD])]
    pair_x,pair_y,pair_axis=paired(2048,TRAIN_SEED+1,pools,["Fly {}","Please {}","Lennä {}"])
    x=np.concatenate((training[0][train_mask],pair_x));y=np.concatenate((training[1][train_mask],pair_y))
    bound=BoundFeatures.from_array(x)
    h=cache.encode(p0,bound)
    val,val_hash=data(2048,TRAIN_SEED+2,"train")
    vm=val[4]>0;vh=cache.encode(p0,val[0][vm])
    vx,vy,va=paired(768,TRAIN_SEED+3,DEV,["Request: {}","Could you {}?","Pyyntö: {}"])
    vph=cache.encode(p0,vx)
    w0,b0=p0["action.weight"],p0["action.bias"]
    base=head_metrics(vh,val[1][vm],w0,b0);base_pair=pair_metrics(vph,vy,va,w0,b0)
    arms=[];selected=None
    for mode in ("uniform","hard"):
        for rate in (.003,.01,.03):
            start=time.perf_counter()
            # This lookup must remain valid despite changes to action weights.
            hh=cache.encode(p0,bound)
            w,b,count=train(hh,y,p0,rate,mode,TRAIN_SEED+4)
            raw,serving=export(artifact,p0,w,b)
            q,qb=serving["action.weight"],serving["action.bias"]
            v=head_metrics(vh,val[1][vm],q,qb);pair=pair_metrics(vph,vy,va,q,qb)
            # Fixed selection uses only development metrics, never final or legacy gates.
            score=(min(v["joint"]-base["joint"],pair["joint"]-base_pair["joint"]),v["allIntents"]+pair["allIntents"],-v["loss"]-pair["loss"])
            rec=dict(mode=mode,rate=rate,validation=v,pairs=pair,score=list(score),computeMs=(time.perf_counter()-start)*1000,**count)
            arms.append(rec)
            if selected is None or score>selected[0]:selected=(score,rec,raw,serving)
    _,chosen,raw,serving=selected
    candidate=out/"candidate.ts";candidate.write_bytes(raw)
    _,p1,h1=load(candidate)
    for k in p0:
        if not np.array_equal(p1[k],serving[k]):raise ValueError("serialization parity")
        if k not in ("action.weight","action.bias") and not np.array_equal(p0[k],p1[k]):raise ValueError("frozen weights changed")
    # Fresh authored lexical holdout and two previously used regression sets.
    fx,fy,fa=paired(1536,TRAIN_SEED+5,FINAL,["Navigation change: {}","To proceed, {}","Lentotoive: {}"])
    fh=cache.encode(p0,fx);pbase=pair_metrics(fh,fy,fa,w0,b0);pcand=pair_metrics(fh,fy,fa,p1["action.weight"],p1["action.bias"])
    legacy=[]
    for seed in (20261203,20261283):
        d,dh=data(1024,seed,"test");a,b=evaluate(p0,d),evaluate(p1,d)
        legacy.append(dict(seed=seed,datasetSha256=dh,baseline=a,candidate=b,passed=gate(a,b)))
    # Prove the decoder path exact on actual holdout batches, not just unchanged weight bytes.
    comparisons=0
    for i in range(0,len(val[0]),64):
        v=tuple(z[i:i+64] for z in val)
        a=forward(p0,v[0],v[2])[-1];b=forward(p1,v[0],v[2])[-1]
        if not np.array_equal(a,b):raise ValueError("decoder regression")
        comparisons+=a.size
    eligible=all(r["passed"] for r in legacy) and pcand["joint"]>=pbase["joint"]+.005 and pcand["allIntents"]>=pbase["allIntents"] and pcand["counterfactualAccuracy"]>=pbase["counterfactualAccuracy"]
    if sha(ACCEPTED.read_bytes())!=h0:raise ValueError("incumbent changed")
    report=dict(schema="warpfield.learning-compiler/v1",sourceSha=source,weightsSha256=h0,candidateSha256=h1,training=dict(rows=len(y),pairedRows=len(pair_y),datasetSha256=fingerprint([x,y]),originalCorpusSha256=train_hash),validation=dict(datasetSha256=val_hash,baseline=base,baselinePairs=base_pair),arms=arms,chosen=chosen,finalPairs=dict(datasetSha256=fingerprint([fx,fy,fa]),baseline=pbase,candidate=pcand),legacy=legacy,decoderExactValues=comparisons,cache=cache.stats(),trainableParameters=w0.size+b0.size,allParameters=sum(v.size for v in p0.values()),eligibleForProductReview=eligible,promoted=False,scope="Synthetic authored lexical data and historical regression sets; frozen encoder/action head candidate, no simulator or live policy change. Equal optimizer rows, hard arm incurs extra scoring. Final not used for selection.")
    (out/"receipt.json").write_text(json.dumps(report,indent=2)+"\n")
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
