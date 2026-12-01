"""V4 compositional semantic edit research. No network model calls.
Same v3 test rows; separate deterministic composition and learned atom classifier.
Train on AX (not HOLD), compare nearest prototypes, linear and learned MLP.
E5 is an optional frozen, locally cached research feature extractor, not our model.
"""
import argparse, hashlib, json, os, re, sys, time
from pathlib import Path
import numpy as np
from corpus_v3 import AX,LANGS,DURATION_FORMS,DUR,REVERSE,KEEP,UNRELATED,FRAME,FIELDS,COUNT,LEGS,MODE,YAW,PITCH,MOOD,SPEED,BOOST,DURATION,batch,fixture
from sklearn.feature_extraction.text import HashingVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.neural_network import MLPClassifier

CLASSES=[(axis,value) for axis,n in enumerate([3,3,3,3,2,4]) for value in range(n)]+[(6,0),(6,1),(6,2)]
C=len(CLASSES)
OFFSETS=[YAW,PITCH,MOOD,SPEED,BOOST,DURATION]
SEED=20261201
def norm(s):return re.sub(r"\s+"," ",s.casefold().strip(" .?!:;," )).strip()
def bank():
 # Only v3 training vocabulary; frame variants are train templates.
 rows=[]
 for lang in LANGS:
  for axis,group in enumerate(AX[lang]):
   for value,phrases in enumerate(group):
    rows.extend((lang,p,CLASSES.index((axis,value))) for p in phrases)
  for v,d in enumerate(DUR):
   rows.extend((lang,f.format(d),CLASSES.index((5,v))) for f in DURATION_FORMS[lang])
  for v,phrases in enumerate(([KEEP[lang]],[REVERSE[lang]],UNRELATED[lang])):
   rows.extend((lang,p,CLASSES.index((6,v))) for p in phrases)
 return rows
# Typed framing is a product contract, not an instruction label. This parser does
# know the synthetic grammar; all comparisons using it have the same advantage.
# It never consults row.actions, label, places or the HOLD phrase dictionary.
def strip_frame(text):
 text=norm(text)
 text=re.sub(r"^(?:please |i want to |could the ship |pilot request:\s*|set a course:\s*|for the next leg,\s*|lennä:\s*|ole hyvä:\s*|haluan että |ohjauspyyntö:\s*|voisimmeko lentää näin:\s*|seuraavalla osuudella:\s*|flyg:\s*|jag vill:\s*|pilotens begäran:\s*|välj kurs:\s*|kan skeppet |under nästa etapp:\s*)","",text)
 return norm(text)
def scopes(text):
 text=strip_frame(text)
 if re.search(r"\b(?:at the same time|undecided|yhtä aikaa|en tiedä|samtidigt|osäkert)\b",text):return "abstain",[]
 # Ordered correction and negation handling: the old command is not executed.
 text=re.sub(r"([^,;]+?)\s*—\s*(?:actually|sittenkin|nej)\s*,?\s*", "", text)
 text=re.sub(r"(?:change that:\s*instead of|i changed my mind:\s*not|muutin mieltäni:\s*älä|jag ångrade mig:\s*inte)\s*[^,;]+[,;]\s*", "",text)
 text=re.sub(r"(?:korjaus:\s*ei|ändra:\s*inte)\s*[^,;]+?\s+(?:vaan|utan)\s+","",text)
 phrases=[]
 for p in re.split(r"[,;]",text):
  p=norm(p)
  p=re.sub(r"^(?:vaan |instead |actually |sittenkin |nej |first |then |ensin |sitten |först |sedan )","",p)
  p=re.sub(r"\s+istället$","",p)
  if not p:continue
  # The v3 contract: negated horizontal/vertical action means do not alter
  # that axis; a standalone "no boost" is a legitimate boost-off command.
  if re.match(r"^(?:do not |avoid |älä |vältä:\s*|inte |undvik:\s*)",p):continue
  phrases.append(p)
 return "normal",phrases
def prepare(prompt):
 if prompt.startswith(("LOG ","LOKI:","LOGG:")):
  t=prompt.split(":",1)[1].strip()
  # Grounded copy from the serialized trace (not learned).
  return {"kind":"log","count":0 if t=="-" else len(t.split(", "))}
 m=re.fullmatch(r"(NAV|MISSION) (en|fi|sv) state=([0-3](?:,[0-3]){5}) (.*)",prompt)
 if not m:raise ValueError("unrecognized structured input")
 kind,lang,raw,text=m.groups();prior=list(map(int,raw.split(",")))
 if kind=="MISSION":
  legs=text.split(";")
  if len(legs)!=2:raise ValueError("mission arity")
  return {"kind":"mission","lang":lang,"prior":prior,"legs":[scopes(x) for x in legs]}
 return {"kind":"nav","lang":lang,"prior":prior,"legs":[scopes(text)]}
def compose(prepared,classify):
 if prepared["kind"]=="log":return [COUNT+prepared["count"]]
 out=[LEGS+1] if prepared["kind"]=="mission" else []
 prior=prepared["prior"]
 for mode,phrases in prepared["legs"]:
  vals=[1,1,*prior[2:]]
  abstain=mode=="abstain"
  if not abstain:
   for text in phrases:
    axis,value=CLASSES[classify(text)]
    if axis==6:
     if value==2:abstain=True;break
     vals=prior[:]
     if value==1:vals[0]=2-vals[0]
    else: vals[axis]=value
  if abstain:vals=[1,1,*prior[2:]]
  out.extend([MODE+int(abstain),*[lo+v for lo,v in zip(OFFSETS,vals)]])
 return out
def metrics(rows,pred):
 groups={k:[] for k in ("nav","mission","log")}
 axis=[];abstain=[];field=np.zeros(7,np.int64);fieldn=0;bad=0;wrong_clear=0
 for r,p in zip(rows,pred):
  true=r["actions"];kind=r["kind"];groups[kind].append(p==true)
  if kind=="nav":
   field+=np.asarray(p)==np.asarray(true);fieldn+=1
   if r["abstain"]:abstain.append(p[0]==true[0]);wrong_clear+=int(p[0]!=true[0])
   else:axis.append(p[1:4]==true[1:4]);bad+=int(p[0]!=true[0])
 return {"rows":len(rows),"navCount":len(groups["nav"]),"missionCount":len(groups["mission"]),"logCount":len(groups["log"]),"exactTypedPlan":float(np.mean(groups["nav"])),"nonAbstainAxisMood":float(np.mean(axis)),"abstainRecall":float(np.mean(abstain)),"wrongClearOnAbstain":wrong_clear,"falseAbstain":bad,"missionExactPlan":float(np.mean(groups["mission"])),"logCountAccuracy":float(np.mean(groups["log"])),"fieldAccuracy":(field/max(1,fieldn)).tolist(),"wholeSuiteExact":float(np.mean([x for v in groups.values() for x in v]))}
def make_training():
 rows=[]
 for lang,p,label in bank():
  rows.append((norm(p),label))
  # Generic punctuation/polite wrappers and lexical erasure, from train only.
  for f in FRAME[lang]:rows.append((norm(f.format(x=p)),label))
  # Model is also trained on clauses with the grammatical leg markers.
  for f in {"en":("first ","then "),"fi":("ensin ","sitten "),"sv":("först ","sedan ")}[lang]:
   rows.append((norm(f+p),label))
 return rows
def dense_char(texts):
 v=HashingVectorizer(analyzer="char",ngram_range=(2,5),n_features=2048,alternate_sign=True,norm="l2",lowercase=False)
 return v.transform(texts).toarray().astype(np.float32)
def fit_mlp(x,y):
 m=MLPClassifier(hidden_layer_sizes=(192,96),activation="relu",solver="adam",alpha=.001,batch_size=64,learning_rate_init=.003,max_iter=220,random_state=SEED,shuffle=True,tol=1e-6,n_iter_no_change=20)
 m.fit(x,y);return m
def nearest(x,y,test):
 score=test@x.T
 return np.asarray(y)[score.argmax(axis=1)]
def encoder(model_path,all_texts):
 from sentence_transformers import SentenceTransformer
 model=SentenceTransformer(model_path,device="cpu",local_files_only=True,trust_remote_code=False)
 model.max_seq_length=64
 z=model.encode(["query: "+s for s in all_texts],batch_size=64,normalize_embeddings=True,show_progress_bar=False,convert_to_numpy=True)
 return z.astype(np.float32)
def serialize(model,kind):
 return {"kind":kind,"classes":model.classes_.tolist(),"weights":[a.astype(np.float32).tolist() for a in model.coefs_],"bias":[a.astype(np.float32).tolist() for a in model.intercepts_]}
def main():
 a=argparse.ArgumentParser()
 a.add_argument("--out",required=True);a.add_argument("--source-sha",required=True);a.add_argument("--model-path");a.add_argument("--rows",type=int,default=256);a.add_argument("--seed",type=int,default=20261209);args=a.parse_args()
 start=time.monotonic();_,_,_,rows=batch(args.seed,0,args.rows,"test")
 fixture_hash=fixture(args.seed,args.rows)[1]
 prepared=[prepare(r["prompt"]) for r in rows]
 train=make_training();xtext=[s for s,_ in train];y=np.asarray([l for _,l in train],np.int64)
 phrases=sorted({p for r in prepared if r["kind"]!="log" for _,ps in r["legs"] for p in ps})
 index={s:i for i,s in enumerate(phrases)}
 x=dense_char(xtext);test=dense_char(phrases)
 report={"schema":"warpfield.v4.compositional-eval.v1","sourceSha":args.source_sha,"fixtureSha256":fixture_hash,"seed":args.seed,"rows":args.rows,"trainingRows":len(train),"uniqueTrainingAtoms":len(set(xtext)),"uniqueEvaluationClauses":len(phrases),"trainingVocabulary":"V3 AX, training frames and explicit state operations only. HOLD not read by classifier. Shared grammar scopes know synthetic input format.","results":{}}
 def assess(name,cls,details=None):
  result=metrics(rows,[compose(p,lambda s:int(cls[index[s]])) for p in prepared]);report["results"][name]={**result,**(details or {})};print(name,json.dumps(report["results"][name]),flush=True)
 assess("char_nearest",nearest(x,y,test))
 linear=LogisticRegression(C=10,max_iter=500,random_state=SEED);linear.fit(x,y);assess("char_linear",linear.predict(test))
 student=fit_mlp(x,y);params=sum(a.size for a in [*student.coefs_,*student.intercepts_])
 assess("own_char_mlp",student.predict(test),{"trainableParameters":params,"iterations":student.n_iter_,"usesFrozenEncoder":False})
 Path(args.out).with_name("own-char-model.json").write_text(json.dumps(serialize(student,"char-hash-mlp"),separators=(",",":"))+"\n")
 if args.model_path:
  import torch
  torch.set_num_threads(2)
  all_text=sorted(set(xtext)|set(phrases));z=encoder(args.model_path,all_text);ix={s:i for i,s in enumerate(all_text)};xt=z[[ix[s] for s in xtext]];te=z[[ix[s] for s in phrases]]
  assess("frozen_e5_nearest",nearest(xt,y,te),{"usesFrozenEncoder":True})
  lin=LogisticRegression(C=10,max_iter=500,random_state=SEED);lin.fit(xt,y);assess("frozen_e5_linear",lin.predict(te),{"usesFrozenEncoder":True})
  both=np.concatenate([x,xt],axis=1);bothte=np.concatenate([test,te],axis=1)
  neural=fit_mlp(both,y);params=sum(a.size for a in [*neural.coefs_,*neural.intercepts_])
  assess("semantic_char_mlp",neural.predict(bothte),{"trainableParameters":params,"iterations":neural.n_iter_,"usesFrozenEncoder":True})
  Path(args.out).with_name("semantic-model.json").write_text(json.dumps(serialize(neural,"frozen-e5-plus-char-mlp"),separators=(",",":"))+"\n")
  report["frozenEncoder"]={"pathBasename":Path(args.model_path).name,"architecture":"existing multilingual E5 small","deploymentDependency":False,"qualification":"Research hybrid needs frozen encoder at inference, not own-only model."}
 report["seconds"]=time.monotonic()-start
 report["qualification"]="Synthetic shared-grammar benchmark, not blinded independent human-language evaluation. Log count is copied. Compare V3 same fixture separately. No production promotion."
 Path(args.out).write_text(json.dumps(report,indent=2)+"\n")
if __name__=="__main__":main()
