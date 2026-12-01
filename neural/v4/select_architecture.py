"""V4.1 task-level selection on training-only lexical holdout, then evaluate fixed suites.
Local frozen encoder and learned heads. Never optimize weights on the evaluation suites.
"""
import argparse, copy, hashlib, itertools, json, random, time
from pathlib import Path
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.neural_network import MLPClassifier
import corpus_v3 as cv
import compose_eval as ce
from compose_eval import CLASSES,OFFSETS,MODE,LEGS,COUNT,norm,prepare,compose,metrics,dense_char,encoder,SEED

def challenge():
 # Authored before this experiment; not an independent human dataset.
 # No challenge utterance is used as a classifier training input.
 # Each item is a natural utterance and explicit semantic target.
 prior=[0,2,1,1,1,2]
 default=[1,1,*prior[2:]]
 rows=[]
 def add(lang,phrase,changes=None,abstain=False,override=None):
  vals=(override[:] if override is not None else default[:])
  for k,v in (changes or {}).items():vals[k]=v
  if abstain:vals=default[:]
  actions=[MODE+int(abstain),*[lo+v for lo,v in zip(OFFSETS,vals)]]
  rows.append({"kind":"nav","lang":lang,"prompt":"NAV "+lang+" state="+",".join(map(str,prior))+" "+phrase,"actions":actions,"abstain":abstain})
 # Each language tests new paraphrases, not merely unseen combinations.
 for lang,items in {
 "en":[("Bank to the port side, sink a little",{0:0,1:0}),("Head towards the east, gain elevation",{0:2,1:2}),("Maintain a flat flight path, go gently",{1:1,3:0}),("Aim for the purple region, push the throttle",{2:2,3:2}),("Switch off the booster, for 4 seconds",{4:0,5:2}),("Drift toward the sunlit region",{2:0}),("Do not turn left",{0:1}),("Don't bank right",{0:1}),("Actually turn left — actually, turn right",{0:2}),("Tell me about Jupiter",None,True),("What is my email address?",None,True),("Left and right at the same time",None,True),("reverse the previous horizontal direction",None,False,[2,2,1,1,1,2]),("keep the previous controls",None,False,prior)],
 "fi":[("Ohjaa alus vasemmalle puolelle, pudota korkeutta",{0:0,1:0}),("Suuntaa kohti itää, ota lisää korkeutta",{0:2,1:2}),("Pidä lento vaakatasossa, etene hitaasti",{1:1,3:0}),("Suuntaa purppuraiseen alueeseen, lisää vauhtia",{2:2,3:2}),("Poista kiihdytys, 4 sekuntia",{4:0,5:2}),("Lennä kohti auringonkeltaista aluetta",{2:0}),("Älä käänny vasemmalle",{0:1}),("Älä kallista oikeaan",{0:1}),("Korjaus: ei länteen vaan itään",{0:2}),("Kerro minulle Jupiterista",None,True),("Mikä sähköpostiosoitteeni on?",None,True),("Vasen ja oikea yhtä aikaa",None,True),("vaihda edellinen vaakasuunta vastakkaiseksi",None,False,[2,2,1,1,1,2]),("pidä edelliset ohjaukset",None,False,prior)],
 "sv":[("Styr mot babords sida, tappa höjd",{0:0,1:0}),("Sikta mot öster, vinn höjd",{0:2,1:2}),("Håll flygbanan horisontell, kör försiktigt",{1:1,3:0}),("Mot det lila området, öka gasen",{2:2,3:2}),("Avaktivera förstärkningen, i 4 sekunder",{4:0,5:2}),("Flyg mot det solgula området",{2:0}),("Inte sväng vänster",{0:1}),("Undvik att styra höger",{0:1}),("Ändra: inte åt väster utan åt öster",{0:2}),("Berätta om Jupiter",None,True),("Vad är min e-postadress?",None,True),("Vänster och höger samtidigt",None,True),("vänd den föregående horisontella riktningen",None,False,[2,2,1,1,1,2]),("behåll tidigare kontroller",None,False,prior)]
 }.items():
  for item in items:add(lang,*item)
 for lang,legs in {
 "en":[("first bank toward port, gain elevation, for 2 seconds; then swing east, sink a little, for 4 seconds",[0,2,1,2,0,2]),("first continue straight ahead, level out, for 1 seconds; then go westward, climb, for 8 seconds",[1,1,0,0,2,3])],
 "fi":[("ensin suuntaa lännen puolelle, ota lisää korkeutta, 2 sekuntia; sitten suuntaa itään, pudota korkeutta, 4 sekuntia",[0,2,1,2,0,2]),("ensin etene suoraan, pidä lento tasaisena, 1 sekuntia; sitten käänny vasempaan, nouse, 8 sekuntia",[1,1,0,0,2,3])],
 "sv":[("först styr mot babord, vinn höjd, i 2 sekunder; sedan mot öster, tappa höjd, i 4 sekunder",[0,2,1,2,0,2]),("först fortsätt rakt fram, håll flygbanan plan, i 1 sekunder; sedan sväng mot väster, stig, i 8 sekunder",[1,1,0,0,2,3])]
 }.items():
  for phrase,lab in legs:
   actions=[LEGS+1]
   for j in (0,3):
    vals=[lab[j],lab[j+1],*prior[2:5],lab[j+2]]
    actions.extend([MODE,*[lo+v for lo,v in zip(OFFSETS,vals)]])
   rows.append({"kind":"mission","lang":lang,"prompt":"MISSION "+lang+" state="+",".join(map(str,prior))+" "+phrase,"actions":actions})
 for lang,prefix in [("en","LOG verified trace:"),("fi","LOKI:"),("sv","LOGG:")]:
  for places in ("-","Frost Gate","Copper Reach, Amber Horizon, Silver Arc"):
   rows.append({"kind":"log","lang":lang,"prompt":prefix+" "+places,"actions":[COUNT+(0 if places=="-" else len(places.split(", ")))]})
 return rows
def data_for(axes):
 old=ce.AX
 try:
  ce.AX=axes
  return ce.make_training()
 finally:ce.AX=old
def split_lexicon():
 rng=random.Random(20261221);tr={};va={}
 for lang,groups in cv.AX.items():
  tr[lang]=[];va[lang]=[]
  for group in groups:
   x=[];y=[]
   for forms in group:
    j=rng.randrange(len(forms));x.append([s for i,s in enumerate(forms) if i!=j]);y.append([forms[j]])
   tr[lang].append(x);va[lang].append(y)
 return tr,va
def get_rows(axes,seed,n):
 old=cv.AX
 try:
  cv.AX=axes
  return cv.batch(seed,0,n,"train")[3]
 finally:cv.AX=old
def prep(rows):
 pp=[prepare(r["prompt"]) for r in rows]
 phrases=sorted({p for r in pp if r["kind"]!="log" for _,ps in r["legs"] for p in ps})
 return pp,phrases
def fit(train,feature,embedding):
 xtext=[s for s,_ in train];y=np.asarray([l for _,l in train])
 x=feature(xtext);z=embedding(xtext)
 a=LogisticRegression(C=10,max_iter=500,random_state=SEED).fit(x,y)
 b=LogisticRegression(C=10,max_iter=500,random_state=SEED).fit(z,y)
 own=MLPClassifier(hidden_layer_sizes=(192,96),activation="relu",solver="adam",alpha=.001,batch_size=64,learning_rate_init=.003,max_iter=220,random_state=SEED,shuffle=True,tol=1e-6,n_iter_no_change=20).fit(x,y)
 def scores(texts):
  tx=feature(texts);tz=embedding(texts)
  # Posterior probabilities and a temperature-calibrated nearest-prototype distribution.
  raw=tz@z.T
  sim=np.stack([raw[:,y==j].max(axis=1) for j in range(len(CLASSES))],axis=1)*30
  prob=np.exp(sim-sim.max(axis=1,keepdims=True));prob/=prob.sum(axis=1,keepdims=True)
  return [a.predict_proba(tx),b.predict_proba(tz),prob,own.predict_proba(tx)]
 return scores,a,b,own
def evaluate(rows,prepared,phrases,scores,weights,threshold=0.):
 m=sum(float(w)*s for w,s in zip(weights,scores));idx={s:i for i,s in enumerate(phrases)}
 # Uncertain or unsupported atom -> clarify (not a flight action).
 def predict(s):
  v=m[idx[s]]
  return len(CLASSES)-1 if v.max()<threshold else int(v.argmax())
 return metrics(rows,[compose(p,predict) for p in prepared])
def combos(n=4,q=4):
 for x in itertools.product(range(q+1),repeat=n):
  if sum(x)==q:yield tuple(v/q for v in x)
def main():
 ap=argparse.ArgumentParser();ap.add_argument("--model-path",required=True);ap.add_argument("--source-sha",required=True);ap.add_argument("--out",required=True);a=ap.parse_args()
 start=time.monotonic();tr,va=split_lexicon()
 train=data_for(tr);full=data_for(cv.AX);val=get_rows(va,20261222,512)
 _,_,_,dev=cv.batch(20261209,0,256,"test");hard=challenge()
 sets=[("validation",val),("common_development",dev),("authored_challenge",hard)]
 prepared={k:prep(v) for k,v in sets}
 alltext=sorted({s for s,_ in train+full}|{p for _,ps in prepared.values() for p in ps})
 import torch;torch.set_num_threads(2)
 em=encoder(a.model_path,alltext);char=dense_char(alltext);ix={s:i for i,s in enumerate(alltext)}
 z=lambda t:em[[ix[s] for s in t]];x=lambda t:char[[ix[s] for s in t]]
 score,*_=fit(train,x,z)
 vprep,vphr=prepared["validation"];vs=score(vphr)
 best=None
 # Select based only on plan and mission exact accuracy on held-out training atoms.
 for weights in combos():
  for threshold in (0.,.35,.5,.65):
   m=evaluate(val,vprep,vphr,vs,weights,threshold)
   objective=(m["exactTypedPlan"]+m["missionExactPlan"])/2
   candidate=(objective,-m["wrongClearOnAbstain"],m["abstainRecall"],-sum(w!=0 for w in weights),-threshold)
   if best is None or candidate>best[0]:best=(candidate,weights,threshold,m)
 _,weights,threshold,validation=best
 print("selected",json.dumps({"weights":weights,"threshold":threshold,"validation":validation}),flush=True)
 # Now refit all heads with full training lexicon; no evaluation labels used.
 score,lin,e5,own=fit(full,x,z)
 arm={"char_linear":((1.,0.,0.,0.),0.),"e5_linear":((0.,1.,0.,0.),0.),"e5_nearest":((0.,0.,1.,0.),0.),"own_mlp":((0.,0.,0.,1.),0.),"validated_mixture":(weights,threshold)}
 out={"schema":"warpfield.v4.1.selection.v1","sourceSha":a.source_sha,"frozenEncoderRevision":Path(a.model_path).name,"validationRows":len(val),"validationSplit":"one training phrase withheld per class and language; no original HOLD used for mixture selection","trainingRows":len(train),"fullTrainingRows":len(full),"selectedWeights":weights,"selectedThreshold":threshold,"selectionValidation":validation,"results":{}}
 for name,rows in sets[1:]:
  pp,phr=prepared[name];ss=score(phr)
  res={k:evaluate(rows,pp,phr,ss,w,t) for k,(w,t) in arm.items()}
  out["results"][name]={"fixtureSha256":hashlib.sha256(json.dumps(rows,sort_keys=True,ensure_ascii=False,separators=(",",":")).encode()).hexdigest(),"metrics":res}
  print(name,json.dumps(res),flush=True)
 # Store small learned classifiers and their selection policy. Frozen model isn't copied.
 dest=Path(a.out).with_name("selected-heads.npz")
 np.savez_compressed(dest,char_coef=lin.coef_,char_bias=lin.intercept_,e5_coef=e5.coef_,e5_bias=e5.intercept_,e5_prototype_features=z([s for s,_ in full]),e5_prototype_classes=np.asarray([l for _,l in full]),**{f"mlp_w{i}":w for i,w in enumerate(own.coefs_)},**{f"mlp_b{i}":v for i,v in enumerate(own.intercepts_)},weights=np.asarray(weights),threshold=np.asarray(threshold),classes=np.asarray(CLASSES))
 out["headArtifact"]={"sha256":hashlib.sha256(dest.read_bytes()).hexdigest(),"bytes":dest.stat().st_size,"file":dest.name}
 out["seconds"]=time.monotonic()-start;out["qualification"]="Synthetic development + agent-authored challenge, not blinded independent human evaluation. Handcrafted grammar shared. Frozen E5 optional comparison. No promotion."
 Path(a.out).write_text(json.dumps(out,indent=2)+"\n")
if __name__=="__main__":main()
