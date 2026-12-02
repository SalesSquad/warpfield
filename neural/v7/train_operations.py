"""V7 operation recognition: learned embedding classifier and strong sparse-text
baselines. Four-language agent-authored lexical families; no human-data claim."""
import argparse,hashlib,json,random,re,struct,time
from pathlib import Path
import numpy as np
B,D,C=4096,32,9
LANGS=("en","fi","sv","de")
# Each class has train-only lexical roots and separate authored test alternatives.
TRAIN={
"en":["fly to {d}|navigate to {d}|head for {d}|visit {d}","avoid hazards by {n} units|keep {n} clearance|give rocks {n} space","maintain altitude {a} for {n} seconds|hold height {a} for {n}s|stay at level {a} for {n}s","optimize time|choose quickest route|minimize travel time","optimize effort|use economical flight|save energy","wait {n} seconds|pause for {n}s|hold position for {n}s","return home|go back to base|head home","transit {d}|travel through {d}|take gate {d}","tell a joke|explain music|unclear direction"],
"fi":["lennä kohteeseen {d}|navigoi paikkaan {d}|suuntaa kohteeseen {d}|vieraile kohteessa {d}","vältä esteitä {n} yksiköllä|pidä {n} turvaväli|jätä kiville {n} tilaa","pidä korkeus {a} ajan {n} sekuntia|säilytä taso {a} {n} sekuntia|ylläpidä korkeutta {a} {n}s","optimoi aika|valitse nopein reitti|minimoi matka-aika","optimoi teho|lennä taloudellisesti|säästä energiaa","odota {n} sekuntia|pysähdy {n}s|pysy paikallasi {n} sekuntia","palaa kotiin|mene takaisin tukikohtaan|suuntaa kotiin","kulje portin {d} kautta|käytä porttia {d}|lennä portin {d} läpi","kerro vitsi|selitä musiikkia|epäselvä suunta"],
"sv":["flyg till {d}|navigera till {d}|styr mot {d}|besök {d}","undvik hinder med {n} enheter|håll {n} säkerhetsavstånd|lämna {n} utrymme kring stenar","håll höjd {a} i {n} sekunder|behåll nivå {a} i {n}s|flyg på höjd {a} i {n}s","optimera tid|välj snabbaste rutten|minimera restiden","optimera ansträngning|flyg ekonomiskt|spara energi","vänta {n} sekunder|pausa i {n}s|håll positionen i {n}s","återvänd hem|gå tillbaka till basen|styr hem","passera porten {d}|använd porten {d}|flyg genom {d}","berätta ett skämt|förklara musik|oklar riktning"],
"de":["fliege nach {d}|navigiere zu {d}|steuere auf {d} zu|besuche {d}","vermeide Hindernisse mit {n} Einheiten|halte {n} Sicherheitsabstand|lasse {n} Raum um Felsen","halte Höhe {a} für {n} Sekunden|bleibe auf Niveau {a} für {n}s|halte Flughöhe {a} für {n}s","optimiere Zeit|wähle schnellste Route|minimiere Reisezeit","optimiere Aufwand|fliege sparsam|spare Energie","warte {n} Sekunden|pausiere für {n}s|halte Position für {n}s","kehre heim|fliege zurück zur Basis|steuere heim","passiere Tor {d}|benutze das Tor {d}|fliege durch {d}","erzähle einen Witz|erkläre Musik|unklare Richtung"]}
HOLD={
"en":["set a course for {d}|rendezvous with {d}","keep clear by {n} units|maintain a buffer of {n}","remain at elevation {a} during {n} seconds|stabilize at height {a} for {n}s","prioritize speed|reduce journey duration","conserve fuel|favor low power consumption","linger {n} seconds|remain stationary for {n}s","retrace to home|bring the craft back to base","cross linked gate {d}|enter passage at {d}","who is the captain|explain gravity"],
"fi":["ota kurssi kohti {d}|saavu kohteeseen {d}","pysy {n} yksikön päässä kivistä|varaa {n} suojavyöhyke","lennä tasolla {a} keston {n} sekuntia|vakauta korkeus {a} ajaksi {n}s","priorisoi nopeus|lyhennä lennon kestoa","säästele polttoainetta|suosi pientä kulutusta","viivy {n} sekuntia|ole liikkumatta {n}s","vie alus takaisin tukikohtaan|palauta alus kotiin","ylitä linkitetty portti {d}|etene väylän {d} kautta","kuka on kapteeni|selitä painovoima"],
"sv":["sätt kurs mot {d}|ankom till {d}","håll dig {n} enheter från stenarna|reservera buffert {n}","stabilisera höjd {a} under {n} sekunder|ligg på nivå {a} i {n}s","prioritera hastighet|korta flygtiden","hushålla med bränsle|föredra låg förbrukning","dröj {n} sekunder|var orörlig i {n}s","för farkosten tillbaka till basen|ta oss tillbaka hem","korsa länkade porten {d}|fortsätt via passage {d}","vem är kaptenen|förklara gravitation"],
"de":["setze Kurs auf {d}|komme bei {d} an","bleibe {n} Einheiten von Felsen entfernt|reserviere Puffer {n}","stabilisiere Höhe {a} während {n} Sekunden|bleibe auf Flugniveau {a} für {n}s","priorisiere Geschwindigkeit|verkürze Flugdauer","schone Treibstoff|bevorzuge niedrigen Verbrauch","verweile {n} Sekunden|sei reglos für {n}s","bringe Schiff zurück zur Basis|führe uns heimwärts","durchquere gekoppeltes Tor {d}|passiere Übergang {d}","wer ist der Kapitän|erkläre Gravitation"]}
def canonical(text):
 text=re.sub(r"(?<!\w)(home|aurora|ember|frost|silver)(?!\w)","destslot",text.lower())
 return " ".join(re.sub(r"(?<!\d)-?\d+(?:\.\d+)?","numslot",text).split())
def fnv(s):
 h=2166136261
 for b in s.encode("utf-8"):h=((h^b)*16777619)&0xffffffff
 return h%B
def ids(text):
 out=[]
 for w in re.findall(r"[^\W_]+",canonical(text),re.UNICODE):
  w="^"+w+"$";out.extend(fnv(w[i:i+n]) for n in range(1,6) for i in range(len(w)-n+1))
 return out[:256] or [0]
def corpus(seed,table,variants):
 r=random.Random(seed);rows=[]
 for lang,groups in table.items():
  for cls,group in enumerate(groups):
   for j,phrase in enumerate(group.split("|")):
    for k in range(variants):
     d=r.choice(["frost","silver"] if cls==7 else ["home","aurora","ember","frost","silver"]);n=r.randint(1,8);a=r.randint(-100,100)
     text=phrase.format(d=d,n=n,a=a)
     if k%4==1:text={"en":"Please ","fi":"Ole hyvä ja ","sv":"Var vänlig och ","de":"Bitte "}[lang]+text
     if k%4==2:text+="!"
     if k%4==3:text=text.capitalize()+"."
     rows.append({"lang":lang,"class":cls,"family":f"{lang}:{cls}:{j}","text":text})
 return rows
def dense(rows):
 x=np.zeros((len(rows),B),np.float32)
 for i,r in enumerate(rows):
  a=ids(r["text"]);np.add.at(x[i],a,1/len(a))
 return x
def softmax(z):
 e=np.exp(z-z.max(1,keepdims=True));return e/e.sum(1,keepdims=True)
def train(rows,steps,seed):
 rng=np.random.default_rng(seed);x=dense(rows);y=np.eye(C,dtype=np.float32)[[r["class"] for r in rows]]
 e=rng.normal(0,.06,(B,D)).astype(np.float32);w=rng.normal(0,.03,(D,C)).astype(np.float32);b=np.zeros(C,np.float32)
 p=[e,w,b];m=[np.zeros_like(z) for z in p];v=[np.zeros_like(z) for z in p]
 for step in range(1,steps+1):
  ix=rng.integers(0,len(x),64);a=x[ix];h=a@e;z=h@w+b;g=(softmax(z)-y[ix])/len(ix)
  grads=[a.T@(g@w.T),h.T@g,g.sum(0)]
  for i,q in enumerate(p):
   m[i]=.9*m[i]+.1*grads[i];v[i]=.99*v[i]+.01*grads[i]**2;q-=.035*(m[i]/(1-.9**step))/(np.sqrt(v[i]/(1-.99**step))+1e-8)
 return p
def quant(p):
 e,w,b=p;es=max(float(np.abs(e).max())/127,1e-8);ws=max(float(np.abs(w).max())/127,1e-8)
 e=np.round(e/es).clip(-127,127).astype(np.int8);w=np.round(w.T/ws).clip(-127,127).astype(np.int8)
 return struct.pack("<4sIIIIff",b"WFO7",1,B,D,C,es,ws)+e.tobytes()+w.tobytes()+b.astype("<f4").tobytes(),e,w,b,es,ws
def predict(q,rows):
 _,e,w,b,es,ws=q
 return np.array([e[ids(r["text"])].astype(np.int32).sum(0)@w.T*(es*ws)/len(ids(r["text"]))+b for r in rows]).argmax(1)
def metric(p,rows):
 y=np.array([r["class"] for r in rows]);return {"count":len(y),"correct":int((p==y).sum()),"accuracy":float((p==y).mean()),"wrongClearance":int(((y==8)&(p!=8)).sum()),"mustAbstain":int((y==8).sum()),"perLanguage":{l:float((p[[r["lang"]==l for r in rows]]==y[[r["lang"]==l for r in rows]]).mean()) for l in LANGS}}
def digest(x):return hashlib.sha256(json.dumps(x,ensure_ascii=False,sort_keys=True,separators=(",",":")).encode()).hexdigest()
def main():
 ap=argparse.ArgumentParser();ap.add_argument("--out",required=True);ap.add_argument("--source-sha",required=True);ap.add_argument("--steps",type=int,default=800);a=ap.parse_args();start=time.monotonic()
 small=corpus(20261261,TRAIN,1);large=corpus(20261261,TRAIN,10);val=corpus(20261262,TRAIN,3);test=corpus(20261263,HOLD,4)
 root=Path(a.out);root.mkdir(parents=True,exist_ok=True)
 report={"schema":"warpfield.v7.ops-training.v1","sourceSha":a.source_sha,"parameterCount":B*D+C*D+C,"stepsEach":a.steps,"trainFamilies":len(small),"smallRows":len(small),"largeRows":len(large),"testFamilies":len({r["family"] for r in test}),"testSha256":digest(test),"validationSha256":digest(val),"results":{}}
 for name,rows in [("small",small),("large",large)]:
  t=time.monotonic();q=quant(train(rows,a.steps,20261265));p=predict(q,test)
  result={"trainRows":len(rows),"validation":metric(predict(q,val),val),"test":metric(p,test),"artifactBytes":len(q[0]),"artifactSha256":hashlib.sha256(q[0]).hexdigest(),"seconds":time.monotonic()-t}
  report["results"][name]=result;(root/(name+".bin")).write_bytes(q[0]);(root/(name+"-fixture.json")).write_text(json.dumps({"rows":test,"predictions":p.tolist()},ensure_ascii=False,separators=(",",":"))+"\n")
  print(name,json.dumps(result),flush=True)
  x=dense(rows);z=dense(test);y=np.eye(C)[[r["class"] for r in rows]]
  # Dense conventional regularized least-squares on the same features. Use
  # canonical unique rows to avoid oversized duplicate Gram matrices.
  _,idx=np.unique(x,axis=0,return_index=True);u=x[idx].astype(np.float64);labels=y[idx]
  n=z/np.maximum(np.linalg.norm(z,axis=1,keepdims=True),1e-9);v=u/np.maximum(np.linalg.norm(u,axis=1,keepdims=True),1e-9)
  report["results"][name+"_nearest"]=metric(labels[(n@v.T).argmax(1)].argmax(1),test)
  ridge=u.T@np.linalg.solve(u@u.T+.0005*np.eye(len(u)),labels)
  report["results"][name+"_ridge"]=metric((z@ridge).argmax(1),test)
 chosen=max(("small","large"),key=lambda k:(report["results"][k]["validation"]["accuracy"],-report["results"][k]["trainRows"]))
 report["selected"]=chosen;report["seconds"]=time.monotonic()-start;report["qualification"]="Own weights only, agent-authored heldout lexical families; not independent human data. 10x row arms share roots; no claim of 10x more knowledge."
 (root/"operation-receipt.json").write_text(json.dumps(report,indent=2)+"\n")
 (root/"model.bin").write_bytes((root/(chosen+".bin")).read_bytes());(root/"fixture.json").write_bytes((root/(chosen+"-fixture.json")).read_bytes())
 print(json.dumps(report),flush=True)
if __name__=="__main__":main()
