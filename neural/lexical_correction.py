"""Separate learned lexical correction research route; no browser activation."""
import argparse,hashlib,json,random,subprocess,time
from pathlib import Path
import numpy as np
from corpus import AXES,HOLD,STYLES,STYLE_HOLD
from fleet_worker import load,data,forward
from learning_compiler import ROOT,ACCEPTED,DEV,FINAL,paired,ActivationCache,fingerprint,head_metrics,pair_metrics,logits

SEED=20261321
# V1 DEV is now explicitly training material. V1 FINAL is historical regression
# only. The following validation and sealed final families are never trained.
EXTRA=[
 [["swing left","take the left-hand route","vasemman kautta"],["do not turn","keep the course steady","suunta muuttumatta"],["swing right","take the right-hand route","oikean kautta"]],
 [["move to a lower altitude","dip lower","korkeutta vähemmän"],["maintain level altitude","same elevation","korkeus muuttumatta"],["move to a higher altitude","lift higher","korkeutta enemmän"]],
 [["gold-tinted light","amber hue","kultainen taivas"],["frozen blue light","frost hue","jäinen taivas"],["lavender light","violet hue","violetti taivas"]],
 [["relaxed flight","slow and peaceful","levollinen lento"],["energetic flight","swift and daring","energinen lento"],["curious flight","a mysterious route","utelias lento"]]]
VALID=[
 [["curve left","vasen kaartuminen"],["retain the bearing","säilytä suunta"],["curve right","oikea kaartuminen"]],
 [["sink lower","madalla lentoa"],["retain the height","säilytä korkeus"],["rise higher","kohota lentoa"]],
 [["golden-colored horizon","kullan sävy"],["frosty-blue horizon","jään sävy"],["amethyst-colored horizon","ametistin sävy"]],
 [["a tranquil ride","levollinen matka"],["a daring ride","rohkea retki"],["an uncanny ride","outo retki"]]]
SEALED=[
 [["bend the route left","kaartakaa vasemmalle"],["keep the bearing unchanged","säilyttäkää suunta"],["bend the route right","kaartakaa oikealle"]],
 [["fly at reduced altitude","lentäkää matalammalla"],["keep the altitude unchanged","säilyttäkää korkeus"],["fly at increased altitude","lentäkää korkeammalla"]],
 [["a golden sky tint","kullanhohtoinen taivas"],["a frosty sky tint","huurteinen sinerrys"],["an amethyst sky tint","ametistinen taivas"]],
 [["a serene passage","levollinen taival"],["a spirited passage","reipas retki"],["a curious passage","salaperäinen retki"]]]
def merge(*pools):return [[sum((p[i][j] for p in pools),[]) for j in range(3)] for i in range(4)]
def softmax(z):
    z=z-z.max(-1,keepdims=True);e=np.exp(z);return e/e.sum(-1,keepdims=True)
def score(p,h,x,w,threshold):
    base=logits(h,p["action.weight"],p["action.bias"])
    alt=(x@w).reshape(-1,4,3)
    probs=softmax(alt);conf=probs.max(-1)
    # Override only on calibrated lexical confidence. No text decoder change.
    return np.where((conf>=threshold)[...,None],alt,base),int((conf>=threshold).sum())
def metrics(z,y,axis=None):
    pred=z.argmax(-1);same=pred==y
    v=z-z.max(-1,keepdims=True)
    loss=float((np.log(np.exp(v).sum(-1))-np.take_along_axis(v,y[...,None],-1)[...,0]).mean())
    result=dict(rows=len(y),joint=float(same[:,:3].all(1).mean()),allIntents=float(same.all(1).mean()),axes=same.mean(0).tolist(),loss=loss)
    if axis is not None:
        both=same.reshape(-1,2,4).all(1)
        result["counterfactualAccuracy"]=float(both[np.arange(len(axis)),axis].mean())
        result["pairExact"]=float(same.reshape(-1,2,4).all((1,2)).mean())
    return result
def design(x):
    # Text features only. Do not let random flight state predict language intent.
    return np.concatenate((x[:,:1024],np.ones((len(x),1),np.float32)),axis=1)
def train(x,y,rate,mode,seed,steps=160,batch=256):
    rng=np.random.default_rng(seed);w=np.zeros((x.shape[1],12),np.float32);m=np.zeros_like(w);v=np.zeros_like(w)
    hard=0
    for i in range(1,steps+1):
        ids=rng.integers(len(y),size=batch)
        if mode=="hard":
            pool=rng.integers(len(y),size=batch*2)
            z=(x[pool]@w).reshape(-1,4,3)
            q=softmax(z);actual=np.take_along_axis(q,y[pool,...,None],-1)[...,0]
            idx=np.argsort(actual.min(1),kind="stable")[:batch//2]
            ids[batch//2:]=pool[idx];hard+=batch//2
        q=softmax((x[ids]@w).reshape(-1,4,3))
        q-=np.eye(3,dtype=np.float32)[y[ids]]
        g=x[ids].T@q.reshape(-1,12)/np.float32(batch*4)+np.float32(.0002)*w
        m=.9*m+.1*g;v=.999*v+.001*g*g
        w-=np.float32(rate)*(m/(1-.9**i))/(np.sqrt(v/(1-.999**i))+1e-8)
    if not np.isfinite(w).all():raise ValueError("nonfinite correction")
    return w,dict(optimizerRows=steps*batch,hardRows=hard,extraScoredRows=steps*batch*2 if mode=="hard" else 0)
def main():
    ap=argparse.ArgumentParser();ap.add_argument("--out",required=True);a=ap.parse_args()
    out=Path(a.out).resolve()
    if out==ROOT or ROOT in out.parents:raise ValueError("candidate output outside checkout required")
    out.mkdir(parents=True,exist_ok=False)
    source=subprocess.check_output(["git","rev-parse","HEAD"],cwd=ROOT,text=True).strip()
    _,p,h=load(ACCEPTED)
    if hashlib.sha256(subprocess.check_output(["git","show","HEAD:src/lib/neural/weights.ts"],cwd=ROOT)).hexdigest()!=h:raise ValueError("source binding")
    cache=ActivationCache(source,"lexical-research")
    original,oh=data(8192,SEED,"train");mask=original[4]>0
    basep=merge([*AXES,STYLES],[*HOLD,STYLE_HOLD],DEV,EXTRA)
    px,py,pa=paired(4096,SEED+1,basep,["Fly {}","Please {}","Lennä {}","Course request: {}"])
    tx=np.concatenate((original[0][mask],px));ty=np.concatenate((original[1][mask],py))
    txd=design(tx)
    dv,dh=data(2048,SEED+2,"train");dm=dv[4]>0;dx,dy=dv[0][dm],dv[1][dm];de=cache.encode(p,dx);dd=design(dx)
    vx,vy,va=paired(1024,SEED+3,VALID,["Could we {}?","Pyyntö: {}","Navigation: {}"]);ve=cache.encode(p,vx);vd=design(vx)
    b0=metrics(logits(de,p["action.weight"],p["action.bias"]),dy)
    b1=metrics(logits(ve,p["action.weight"],p["action.bias"]),vy,va)
    arms=[];chosen=None
    for mode in ("uniform","hard"):
        for rate in (.01,.03):
            start=time.perf_counter();w,count=train(txd,ty,rate,mode,SEED+4)
            for threshold in (.75,.85,.95,.99):
                z,over=score(p,de,dd,w,threshold);a=metrics(z,dy)
                z,n=score(p,ve,vd,w,threshold);b=metrics(z,vy,va)
                # Hard constraint on familiar language, maximize new lexical quality.
                acceptable=a["joint"]>=b0["joint"] and a["allIntents"]>=b0["allIntents"]
                key=(acceptable,b["joint"],b["allIntents"],b["counterfactualAccuracy"],-b["loss"])
                rec=dict(mode=mode,rate=rate,threshold=threshold,validation=a,pairs=b,validationOverrides=over,pairOverrides=n,score=list(key),computeMs=(time.perf_counter()-start)*1000,**count)
                arms.append(rec)
                if chosen is None or key>chosen[0]:chosen=(key,rec,w.copy())
    key,selection,w=chosen
    raw=w.astype("<f4").tobytes();(out/"correction.f32").write_bytes(raw)
    restored=np.frombuffer((out/"correction.f32").read_bytes(),dtype="<f4").reshape(w.shape)
    if not np.array_equal(w,restored):raise ValueError("artifact parity")
    def check(x,y,axis=None):
        e=cache.encode(p,x);d=design(x);base=metrics(logits(e,p["action.weight"],p["action.bias"]),y,axis)
        z,n=score(p,e,d,restored,selection["threshold"])
        return dict(baseline=base,candidate=metrics(z,y,axis),overrides=n,datasetSha256=fingerprint([x,y]+([axis] if axis is not None else [])))
    fx,fy,fa=paired(1536,SEED+5,SEALED,["Proceed with {}","Lentotoive: {}","Ship request: {}"])
    final=check(fx,fy,fa)
    hx,hy,ha=paired(1536,20261306,FINAL,["Navigation change: {}","To proceed, {}","Lentotoive: {}"])
    previous=check(hx,hy,ha)
    legacy=[]
    for seed in (20261203,20261283):
        d,digest=data(1024,seed,"test");m=d[4]>0
        legacy.append(dict(seed=seed,**check(d[0][m],d[1][m])))
    def nonreg(r):return r["candidate"]["joint"]>=r["baseline"]["joint"] and r["candidate"]["allIntents"]>=r["baseline"]["allIntents"] and r["candidate"]["loss"]<=r["baseline"]["loss"]
    eligible=key[0] and all(nonreg(r) for r in legacy) and nonreg(previous) and nonreg(final) and final["candidate"]["joint"]>=final["baseline"]["joint"]+.005 and final["candidate"]["counterfactualAccuracy"]>=final["baseline"]["counterfactualAccuracy"]
    result=dict(schema="warpfield.lexical-correction/v1",sourceSha=source,weightsSha256=h,correctionSha256=hashlib.sha256(raw).hexdigest(),shape=list(w.shape),trainingRows=len(ty),trainSha256=fingerprint([tx,ty]),validation=dict(baseline=b0,pairs=b1,datasetSha256=dh),arms=arms,chosen=selection,final=final,previous=previous,legacy=legacy,eligibleForProductReview=eligible,promoted=False,scope="Experimental additive lexical action classifier and confidence selection; not serving model, no decoder invocation or product guard integration. Equal optimizer rows, extra hard-mining scoring. Synthetic lexical families, V1 dev explicitly reused as train; new sealed final never used for selection.")
    (out/"receipt.json").write_text(json.dumps(result,indent=2)+"\n")
    print(json.dumps({k:v for k,v in result.items() if k!="arms"},indent=2))
if __name__=="__main__":main()
