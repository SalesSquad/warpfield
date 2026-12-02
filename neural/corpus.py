"""Warpfield: train a local structured language model on MLX, export quantized browser weights.
Synthetic flight corpus, independent template holdout, linear baseline, deterministic seeds.
No remote model, no dataset download. The decoder uses copied fact slots, never fabricated visits.
"""
import base64, json, math, random, re, time, hashlib
from pathlib import Path
import numpy as np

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
