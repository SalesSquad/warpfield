"""V5 learned planner data. Existing V3 semantic contracts, broader training-only lexicon.
No external inference or human data. V4 development and challenge rows are excluded
from training; they are not independent blind tests. Validation with held-out lexical atoms.
"""
import copy, hashlib, json, math, random, re
from functools import lru_cache
import numpy as np
import corpus_v3 as cv
import compose_eval as ce
from select_architecture import challenge
DIM=1024
CHUNKS=16
META=5
STATE=22
WIDTH=128
CARD=[2,3,3,3,3,2,4]*2
OFFSETS=[cv.MODE,cv.YAW,cv.PITCH,cv.MOOD,cv.SPEED,cv.BOOST,cv.DURATION]*2
EXTRA={
"en":[[["make a port turn","swing to the west","rotate counterclockwise","take the left-hand course","move the nose toward port"],["fly without banking","continue on heading","travel directly ahead","do not change heading"],["make a starboard turn","swing to the east","rotate clockwise","take the right-hand course","move the nose toward starboard"]],
[["lose altitude","dip the nose","take a lower flight path","head below"],["keep the flight path flat","do not change altitude","remain at current height","fly horizontally"],["gain altitude","lift the nose","take a higher flight path","head above"]],
[["amber-colored space","warm orange light","yellow nebula","copper-colored region"],["blue-white space","freezing region","cool sapphire light","frozen nebula"],["lavender region","amethyst-colored space","purple nebula","indigo light"]],
[["reduce cruise speed","throttle back","take it slowly","decelerate","ease off"],["regular cruise","standard pace","usual velocity"],["throttle forward","go at full cruise","pick up speed","speed up","increase throttle"]],
[["disengage acceleration assist","deactivate the booster","turn boost off","disable the booster"],["activate acceleration assist","engage the booster","turn boost on","use the booster"]]],
"fi":[[["ohjaa paapuuriin","kaarru länteen","käännä nokkaa vasemmalle","valitse vasen reitti","vasemmalle kaartava lento"],["säilytä lentokurssi","jatka samaan suuntaan","lennä suoraa linjaa"],["ohjaa tyyrpuuriin","kaarru itään","käännä nokkaa oikealle","valitse oikea reitti"]],
[["vähennä lentokorkeutta","kallista nokka alas","valitse matalampi reitti","lennä alempana"],["säilytä nykyinen korkeus","älä muuta korkeutta","lennä vaakalinjaa"],["lisää lentokorkeutta","kallista nokka ylös","valitse ylempi reitti","lennä korkeammalla"]],
[["oranssi tähtisumu","kuparinsävyinen tila","keltainen hohde","meripihkan sävyinen alue"],["sinivalkoinen tähtisumu","pakkasen sävy","viileä safiiri","huurteinen alue"],["laventelin sävy","ametistin värinen tila","purppurainen tähtisumu","indigon sävy"]],
[["pienennä matkanopeutta","laske kaasua","jarruta","hiljennä vauhtia"],["tavanomainen matkanopeus","keskitasoinen nopeus","tuttu matkavauhti"],["kasvata matkanopeutta","nosta kaasua","lisää lentovauhtia","täysi matkanopeus"]],
[["poista nopeustehostin","kytke boosteri pois","lopeta tehostaminen"],["aktivoi nopeustehostin","kytke boosteri päälle","aloita tehostaminen"]]],
"sv":[[["styr åt babord","gira åt väster","vrid nosen åt vänster","välj den vänstra kursen"],["behåll flygriktningen","fortsätt i samma riktning","flyg utan sväng"],["styr åt styrbord","gira åt öster","vrid nosen åt höger","välj den högra kursen"]],
[["förlora höjd","tippa nosen ned","välj en lägre bana","flyg längre ner"],["behåll nuvarande höjd","ändra inte höjden","flyg vågrätt"],["öka flyghöjden","tippa nosen upp","välj en högre bana","flyg längre upp"]],
[["orange nebulosa","kopparfärgat ljus","gult sken","bärnstensregion"],["blåvit nebulosa","frostigt område","svalt safirljus","frusen rymd"],["lavendelfärgat område","ametistljus","purpurnebulosa","indigofärgat sken"]],
[["sänk marschfarten","dra av gasen","bromsa","ta det lugnt"],["ordinarie fart","standardhastighet","vanlig hastighet"],["höj marschfarten","öka hastigheten","gasa på","full marschfart"]],
[["koppla ur förstärkaren","avaktivera boostern","sluta förstärka"],["koppla in förstärkaren","aktivera boostern","börja förstärka"]]]
}
# New paraphrase families, not edits based on model outputs. Exclude exact substrings
# of existing authored challenge and HOLD; no target labels used for filtering.
def lexicons():
 hard=challenge()
 forbidden=[r["prompt"].casefold() for r in hard]
 forbidden += [p.casefold() for groups in cv.HOLD.values() for g in groups for vals in g for p in vals]
 axes=copy.deepcopy(cv.AX)
 for lang,groups in EXTRA.items():
  for a,g in enumerate(groups):
   for j,phrases in enumerate(g):
    for p in phrases:
     if not any(p.casefold() in f for f in forbidden):axes[lang][a][j].append(p)
 rng=random.Random(20261224);train={};val={}
 for lang,groups in axes.items():
  train[lang]=[];val[lang]=[]
  for g in groups:
   x=[];y=[]
   for forms in g:
    j=rng.randrange(len(forms));x.append([s for i,s in enumerate(forms) if i!=j]);y.append([forms[j]])
   train[lang].append(x);val[lang].append(y)
 return axes,train,val
def rows_from(axes,seed,n):
 old=(cv.AX,cv.FRAME,cv.CORRECT,cv.NEGATE)
 cv.AX=axes
 cv.FRAME={k:old[1][k]+v for k,v in {"en":["{x}.","Flight directive: {x}.","Can you {x}?"],"fi":["{x}.","Lentokäsky: {x}.","Voitko {x}?"],"sv":["{x}.","Flygorder: {x}.","Kan du {x}?"]}.items()}
 cv.CORRECT={k:old[2][k]+v for k,v in {"en":["{old} — actually, {new}","instead of {old}, {new}"],"fi":["{old} — sittenkin {new}","ei {old} vaan {new}"],"sv":["{old} — nej, {new} istället","inte {old} utan {new}"]}.items()}
 cv.NEGATE={k:old[3][k]+v for k,v in {"en":["do not {x}"],"fi":["älä {x}"],"sv":["inte {x}"]}.items()}
 try:
  # Unlike byte-transformer training, typed planner does not truncate by context.
  return [cv.sample(seed,i,"train") for i in range(n)]
 finally:cv.AX,cv.FRAME,cv.CORRECT,cv.NEGATE=old
def fnv(s):
 h=2166136261
 # Use UTF-8 bytes identically in JS.
 for b in s.encode("utf-8"):h=((h^b)*16777619)&0xffffffff
 return h
@lru_cache(maxsize=40000)
def features(text):
 text=" ".join(text.lower().split())[:512]
 x=np.zeros(DIM,np.float32)
 # Whole clause and individual words, no semantic dictionary.
 for word in re.findall(r"[^\W_]+",text,re.UNICODE):
  w="^"+word+"$"
  for n in (2,3,4,5):
   for j in range(len(w)-n+1):
    h=fnv(w[j:j+n]);x[h%DIM]+=1 if h>>31==0 else -1
  h=fnv("W:"+word);x[h%DIM]+=2 if h>>31==0 else -2
 for a,b in zip(text.split(),text.split()[1:]):
  h=fnv("B:"+a+" "+b);x[h%DIM]+=1 if h>>31==0 else -1
 v=np.linalg.norm(x)
 if v:x/=v
 return x
def parse(prompt):
 if prompt.startswith(("LOG ","LOKI:","LOGG:")):
  t=prompt.split(":",1)[1].strip()
  return {"kind":"log","count":0 if t=="-" else len(t.split(", "))}
 m=re.fullmatch(r"(NAV|MISSION) (en|fi|sv) state=([0-3](?:,[0-3]){5}) (.*)",prompt)
 if not m:raise ValueError("invalid typed input")
 kind,lang,raw,text=m.groups();prior=list(map(int,raw.split(",")))
 if any(v>=n for v,n in zip(prior,[3,3,3,3,2,4])):raise ValueError("invalid prior")
 if len(text)>512:raise ValueError("overlong command")
 chunks=[];meta=[];delim=0;leg=0
 for s in re.split(r"([,;—])",text):
  if s in (",",";","—"):
   delim={",":1,";":2,"—":3}[s];leg=min(1,leg+(s==";"));continue
  s=" ".join(s.strip().lower().split())
  if not s:continue
  chunks.append(s);meta.append([float(delim==i) for i in range(4)]+[float(leg)])
 if not chunks or len(chunks)>CHUNKS:raise ValueError("chunk bound")
 state=[]
 for v,n in zip(prior,[3,3,3,3,2,4]):state.extend(float(v==i) for i in range(n))
 state+=[float(kind=="MISSION")]+[float(lang==l) for l in cv.LANGS]
 return {"kind":kind.lower(),"lang":lang,"prior":prior,"chunks":chunks,"meta":meta,"state":state}
def target(row):
 actions=row["actions"];kind=row["kind"]
 if kind=="log":return None
 if kind=="mission":actions=actions[1:]
 vals=np.zeros(14,np.int64);mask=np.zeros(14,np.float32)
 for i,a in enumerate(actions):
  vals[i]=a-OFFSETS[i];mask[i]=1;assert 0<=vals[i]<CARD[i]
 return vals,mask
def suite(seed=20261209,size=256):
 return cv.batch(seed,0,size,"test")[3]
def digest(rows):
 return hashlib.sha256(json.dumps(rows,sort_keys=True,ensure_ascii=False,separators=(",",":")).encode()).hexdigest()
def atom_bank(axes):
 old=ce.AX
 try:
  ce.AX=axes;return ce.make_training()
 finally:ce.AX=old
def build(rows):
 # Feature bank dedup avoids dense corpus copies.
 ids={};texts=[];idx=[];metadata=[];states=[];ys=[];masks=[]
 for r in rows:
  if r["kind"]=="log":continue
  try:p=parse(r["prompt"])
  except ValueError:continue
  ch=np.full(CHUNKS,-1,np.int32);me=np.zeros((CHUNKS,META),np.float32)
  for i,s in enumerate(p["chunks"]):
   if s not in ids:ids[s]=len(texts);texts.append(s)
   ch[i]=ids[s];me[i]=p["meta"][i]
  y,m=target(r);idx.append(ch);metadata.append(me);states.append(p["state"]);ys.append(y);masks.append(m)
 return {"bank":np.stack([features(t) for t in texts]),"idx":np.stack(idx),"meta":np.stack(metadata),"state":np.asarray(states,np.float32),"y":np.stack(ys),"mask":np.stack(masks)}
