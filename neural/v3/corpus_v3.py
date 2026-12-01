"""V3 deterministic multilingual conditional-generation curriculum.
Train/validation/test use distinct surface-form families; heldout remains synthetic.
No model/provider request, no private user corpus. Canonical output tokens are typed.
"""
import random, hashlib, json
import numpy as np
PAD,BOS,SEP,EOS=0,1,2,3
BYTE=4
MODE,YAW,PITCH,MOOD,SPEED,BOOST,DURATION,COUNT=260,262,265,268,271,274,276,280
LEGS=290
VOCAB=320
CONTEXT=256
FIELDS=[(MODE,2),(YAW,3),(PITCH,3),(MOOD,3),(SPEED,3),(BOOST,2),(DURATION,4)]
LANGS=("en","fi","sv")
DUR=(1,2,4,8)
# Each row: semantic class -> alternative training forms; all three languages.
AX={
"en":[[["turn left","head west","veer to port","bank left"],["hold course","continue straight","keep heading"],["turn right","head east","veer to starboard","bank right"]],
      [["descend","pitch down","lower the nose"],["fly level","maintain altitude","level out"],["climb","pitch up","raise the nose"]],
      [["amber","warm golden light","copper"],["ice blue","cold frost","icy"],["violet","purple haze","indigo"]],
      [["slow down","low speed","gentle cruise"],["normal speed","cruise normally"],["accelerate","high speed","fast cruise"]],
      [["disable boost","without boost","boost off"],["enable boost","engage boost","boost on"]]],
"fi":[[["käänny vasemmalle","länteen","ohjaa vasemmalle"],["jatka suoraan","pidä suunta","suoraan eteen"],["käänny oikealle","itään","ohjaa oikealle"]],
      [["laskeudu","alas","laske nokkaa"],["vaakasuoraan","pidä korkeus","tasainen lento"],["nouse","ylös","nosta nokkaa"]],
      [["meripihka","lämmin kultainen","kupari"],["jäinen","kylmä sininen","jää"],["violetti","purppura","liila"]],
      [["hidasta","hidas vauhti","rauhallinen nopeus"],["normaalinopeus","tavallinen vauhti"],["kiihdytä","nopea vauhti","suuri nopeus"]],
      [["tehostus pois","ilman boostia","boost pois"],["tehostus päälle","käytä boostia","boost päälle"]]],
"sv":[[["sväng vänster","västerut","åt babord"],["håll kursen","fortsätt rakt","rakt fram"],["sväng höger","österut","åt styrbord"]],
      [["sjunk","neråt","sänk nosen"],["håll höjden","plant","jämn höjd"],["stig","uppåt","höj nosen"]],
      [["bärnsten","varmt gyllene","koppar"],["isblå","kall frost","isig"],["violett","lila","purpur"]],
      [["sakta ner","låg fart","långsamt"],["normal fart","marschfart"],["accelerera","hög fart","snabbt"]],
      [["stäng av boost","utan boost","boost av"],["aktivera boost","slå på boost","boost på"]]]
}
HOLD={
"en":[[["leftward","westbound","turn towards port"],["stay on the present heading","straight ahead"],["rightward","eastbound","turn towards starboard"]],
      [["go lower","descending path"],["stay at this altitude","horizontal flight"],["go higher","ascending path"]],
      [["golden glow","amber colored"],["frosted blue","ice colored"],["purple light","violet colored"]],
      [["reduce velocity","slower than cruise"],["ordinary cruising speed","moderate pace"],["increase velocity","rapid travel"]],
      [["leave boost disabled","no boost"],["switch boost on","boost enabled"]]],
"fi":[[["vasempaan päin","länsisuuntaan"],["nykyinen lentosuunta","suoraan eteenpäin"],["oikeaan päin","itäsuuntaan"]],
      [["laske alemmas","alaspäin"],["samalla korkeudella","pidä lentokorkeus"],["nouse korkeammalle","ylöspäin"]],
      [["kullanvärinen","lämpimään"],["kylmään","jäisen sininen"],["violettiin","purppuraan"]],
      [["vähennä nopeutta","hitaammin"],["normaali matkavauhti","keskivauhti"],["lisää nopeutta","nopeammin"]],
      [["pidä tehostus pois","ei boostia"],["kytke tehostus päälle","boost käytössä"]]],
"sv":[[["vänsterut","mot babord"],["fortsätt på nuvarande kurs","rakt vidare"],["högerut","mot styrbord"]],
      [["gå lägre","nedåtgående"],["samma höjd","horisontellt"],["gå högre","uppåtgående"]],
      [["gyllene ljus","bärnstensfärgad"],["frostigt blått","isfärgad"],["violett ljus","purpurfärgad"]],
      [["minska farten","långsammare"],["vanlig marschfart","måttlig fart"],["öka farten","snabbare"]],
      [["lämna boost av","ingen boost"],["koppla på boost","boost aktiverad"]]]
}
FRAME={"en":["Please {x}.","Pilot request: {x}.","I want to {x}.","Set a course: {x}."],"fi":["Lennä: {x}.","Ole hyvä: {x}.","Haluan että {x}.","Ohjauspyyntö: {x}."],"sv":["Flyg: {x}.","Jag vill: {x}.","Pilotens begäran: {x}.","Välj kurs: {x}."]}
NEWFRAME={"en":["Could the ship {x}?","For the next leg, {x}."],"fi":["Voisimmeko lentää näin: {x}?","Seuraavalla osuudella: {x}."],"sv":["Kan skeppet {x}?","Under nästa etapp: {x}."]}
CORRECT={"en":["{old} — actually, {new}","change that: instead of {old}, {new}"],"fi":["{old} — sittenkin {new}","korjaus: ei {old} vaan {new}"],"sv":["{old} — nej, {new} istället","ändra: inte {old} utan {new}"]}
CORRECT_TEST={"en":["I changed my mind: not {old}; {new}"],"fi":["muutin mieltäni: älä {old}, vaan {new}"],"sv":["jag ångrade mig: inte {old}; {new}"]}
NEGATE={"en":["do not {x}","avoid {x}"],"fi":["älä {x}","vältä: {x}"],"sv":["inte {x}","undvik: {x}"]}
CONFLICT={"en":["{a} and {b} at the same time","either {a} or {b}, undecided"],"fi":["{a} ja {b} yhtä aikaa","joko {a} tai {b}, en tiedä"],"sv":["{a} och {b} samtidigt","antingen {a} eller {b}, osäkert"]}
UNRELATED={"en":["what time is it","tell me a joke","open my calendar"],"fi":["mitä kello on","kerro vitsi","avaa kalenteri"],"sv":["vad är klockan","berätta ett skämt","öppna kalendern"]}
DURATION_FORMS={"en":["for {} seconds","during {} seconds"],"fi":["{} sekuntia","{} sekunnin ajan"],"sv":["i {} sekunder","under {} sekunder"]}
REVERSE={"en":"reverse the previous horizontal direction","fi":"vaihda edellinen vaakasuunta vastakkaiseksi","sv":"vänd den föregående horisontella riktningen"}
KEEP={"en":"keep the previous controls","fi":"pidä edelliset ohjaukset","sv":"behåll tidigare kontroller"}
NAMES=[a+" "+b for a in ("Amber","Frost","Azure","Violet","Copper","Silver","Indigo","Golden","Cinder","Glacial") for b in ("Meridian","Reach","Horizon","Passage","Halo","Drift","Lantern","Veil","Gate","Arc")]
LABELS={"en":[["left","straight","right"],["down","level","up"],["amber","ice","violet"],["slow","normal","fast"],["off","on"]],
"fi":[["vasen","suoraan","oikea"],["alas","vaaka","ylös"],["meripihka","jää","violetti"],["hidas","normaali","nopea"],["pois","päällä"]],
"sv":[["vänster","rakt","höger"],["ner","plant","upp"],["bärnsten","is","violett"],["låg","normal","hög"],["av","på"]]}
def encode(s): return [BYTE+b for b in s.encode("utf-8")]
def decode(ids):return bytes(i-BYTE for i in ids if BYTE<=i<BYTE+256).decode("utf-8","replace")
def sample(seed,index,split="train",force_kind=None):
 r=random.Random((seed<<32)^index)
 lang=r.choice(LANGS); train=split=="train"
 if force_kind=="log" or (force_kind is None and r.random()<.23):
  n=r.randrange(9); places=r.sample(NAMES,n)
  # Names are fictional observed facts. Holdout uses distinct order/surface forms.
  trace=", ".join(places) if places else "-"
  prompt=(("LOG record: " if train else "LOG verified trace: ")+trace) if lang=="en" else (("LOKI: " if lang=="fi" else "LOGG: ")+trace)
  latest=", ".join(places[-3:]) if n else ""
  templates={"en":("Recorded arrivals: {}. Recent: {}.","Flight recorded. No sector arrivals."),
             "fi":("Saapumisia: {}. Viimeksi: {}.","Lento tallennettu. Ei sektorivierailuja."),
             "sv":("Ankomster: {}. Senast: {}.","Flygningen sparad. Inga sektorbesök.")}
  body=templates[lang][0].format(n,latest) if n else templates[lang][1]
  return {"kind":"log","lang":lang,"prompt":prompt,"actions":[COUNT+n],"text":body,"places":places,"label":n}
 pool=AX[lang] if train else HOLD[lang]
 if force_kind=="mission" or (force_kind is None and r.random()<.20):
  prior=[r.randrange(3),r.randrange(3),r.randrange(3),r.randrange(3),r.randrange(2),r.randrange(4)]
  vals=[];parts=[];actions=[LEGS+1]
  for leg in range(2):
   a,b,t=r.randrange(3),r.randrange(3),r.randrange(4)
   cur=[a,b,prior[2],prior[3],prior[4],t];vals.append(cur)
   parts.append(", ".join([r.choice(pool[0][a]),r.choice(pool[1][b]),r.choice(DURATION_FORMS[lang]).format(DUR[t])]))
   actions.extend([MODE,YAW+a,PITCH+b,MOOD+cur[2],SPEED+cur[3],BOOST+cur[4],DURATION+t])
  glue={"en":("first ","; then "),"fi":("ensin ","; sitten "),"sv":("först ","; sedan ")}[lang]
  prompt="MISSION "+lang+" state="+",".join(map(str,prior))+" "+glue[0]+parts[0]+glue[1]+parts[1]+"."
  labels=LABELS[lang]
  body={"en":"Two legs: ","fi":"Kaksi osuutta: ","sv":"Två etapper: "}[lang]+"; ".join(labels[0][v[0]]+", "+labels[1][v[1]]+", "+str(DUR[v[5]])+"s" for v in vals)+"."
  return {"kind":"mission","lang":lang,"prompt":prompt,"actions":actions,"text":body,"label":vals}
 prior=[r.randrange(3),r.randrange(3),r.randrange(3),r.randrange(3),r.randrange(2),r.randrange(4)]
 vals=[1,1,prior[2],prior[3],prior[4],prior[5]]
 style=r.randrange(10); abstain=False
 if style==0:parts=[r.choice(UNRELATED[lang])];abstain=True
 elif style==1:
  axis=r.randrange(2);old=r.randrange(3);new=(old+1+r.randrange(2))%3
  parts=[r.choice(CONFLICT[lang]).format(a=r.choice(pool[axis][old]),b=r.choice(pool[axis][new]))];abstain=True
 elif style==2:
  axis=r.randrange(2);old=r.choice([0,2]);parts=[r.choice(NEGATE[lang]).format(x=r.choice(pool[axis][old]))]
  vals[axis]=1
 elif style==3:
  vals=prior[:];vals[0]=2-vals[0];parts=[REVERSE[lang]]
 elif style==4:
  vals=prior[:];parts=[KEEP[lang]]
 else:
  axes=r.sample(range(5),r.randrange(1,6));parts=[]
  for axis in axes:
   val=r.randrange(len(pool[axis]));vals[axis]=val
   phrase=r.choice(pool[axis][val])
   if style==5 and axis==axes[0]:
    old=(val+1)%len(pool[axis]);phrase=r.choice(CORRECT[lang] if train else CORRECT_TEST[lang]).format(old=r.choice(pool[axis][old]),new=phrase)
   parts.append(phrase)
  if r.random()<.55:
   vals[5]=r.randrange(4);parts.append(r.choice(DURATION_FORMS[lang]).format(DUR[vals[5]]))
  r.shuffle(parts)
 if abstain: vals=[1,1,prior[2],prior[3],prior[4],prior[5]]
 frame=r.choice(FRAME[lang] if train else NEWFRAME[lang])
 # Typed state is shared across languages, so "keep" and "reverse" are learnable.
 prompt="NAV "+lang+" state="+",".join(map(str,prior))+" "+frame.format(x=", ".join(parts))
 labels=LABELS[lang]
 if abstain: body={"en":"Course unchanged. Clarify request.","fi":"Suunta ennallaan. Tarkenna pyyntö.","sv":"Oförändrad kurs. Förtydliga."}[lang]
 else: body={"en":"Course: ","fi":"Suunta: ","sv":"Kurs: "}[lang]+", ".join(labels[i][vals[i]] for i in range(5))+", "+str(DUR[vals[5]])+"s."
 actions=[MODE+int(abstain),YAW+vals[0],PITCH+vals[1],MOOD+vals[2],SPEED+vals[3],BOOST+vals[4],DURATION+vals[5]]
 return {"kind":"nav","lang":lang,"prompt":prompt,"actions":actions,"text":body,"label":vals,"abstain":abstain}
def pack(row,context=CONTEXT):
 prefix=[BOS]+encode(row["prompt"])+[SEP]
 target=row["actions"]+encode(row["text"])+[EOS]
 if len(prefix)+len(target)>context+1:
  # Reject oversized examples, never silently truncate an instruction or fact.
  return None
 seq=prefix+target
 x=np.zeros(context,np.int32);y=x.copy();w=np.zeros(context,np.float32)
 x[:len(seq)-1]=seq[:-1];y[:len(seq)-1]=seq[1:]
 start=len(prefix)-1
 w[start:len(seq)-1]=1;w[start:start+len(row["actions"])]=4
 return x,y,w
def batch(seed,step,size,split="train",context=CONTEXT):
 rows=[];items=[];idx=step*size*16
 while len(rows)<size:
  row=sample(seed,idx,split);idx+=1;packed=pack(row,context)
  if packed is not None: rows.append(packed);items.append(row)
  if idx>step*size*16+size*16:raise RuntimeError("too many oversized examples")
 x,y,w=(np.stack(z) for z in zip(*rows))
 length=min(context,((max(np.count_nonzero(z) for z in x)+15)//16)*16)
 return x[:,:length],y[:,:length],w[:,:length],items
def fixture(seed=20261209,size=256,context=CONTEXT):
 *_,r=batch(seed,0,size,"test",context)
 raw=json.dumps(r,sort_keys=True,ensure_ascii=False,separators=(",",":")).encode()
 return r,hashlib.sha256(raw).hexdigest()
