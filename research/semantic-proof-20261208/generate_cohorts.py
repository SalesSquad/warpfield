"""Synthetic bounded four-clause evaluation; no human or live steering data."""
import json,random,sys
from pathlib import Path
from corpus import AXES,HOLD,STYLES,STYLE_HOLD
from learning_compiler import DEV,FINAL
from lexical_correction import EXTRA,VALID,SEALED,merge
ROOT=Path(__file__).resolve().parent
TRAIN=merge([*AXES,STYLES],[*HOLD,STYLE_HOLD],DEV,EXTRA,VALID,SEALED,FINAL)
# New exact phrases were authored separately from dictionary. Stems overlap by design.
DEVELOP=[
 [["turning left","vasemman puolen kautta"],["hold your present direction","nykyinen suuntakulma"],["turning right","oikean puolen kautta"]],
 [["go lower in altitude","vähennä korkeutta"],["keep altitude constant","korkeus ennallaan"],["go higher in altitude","kasvata korkeutta"]],
 [["warm golden glow","kultainen valo"],["icy blue glow","jäinen valo"],["violet purple glow","violetti valo"]],
 [["a calm cruise","rauhallinen matka"],["a bold cruise","rohkea matka"],["a mysterious cruise","salaperäinen matka"]]]
FINAL_NEW=[
 [["bank leftward","kaartuminen vasemmalle"],["keep our current course","säilytä nykyinen suunta"],["bank rightward","kaartuminen oikealle"]],
 [["descend to a lower elevation","laskeudu matalammalle"],["maintain our current altitude","pidä nykyinen lentokorkeus"],["ascend to a higher elevation","nouskaa korkeammalle"]],
 [["a warm amber horizon","kullanvärinen taivas"],["a cold icy horizon","huurteisen sininen taivas"],["a purple lavender horizon","purppuranvärinen taivas"]],
 [["a gentle peaceful passage","rauhallinen taival"],["a fast dramatic passage","vauhdikas taival"],["a strange enigmatic passage","arvoituksellinen retki"]]]
def pairs(n,seed,pools):
 r=random.Random(seed);rows=[]
 for i in range(n):
  axis=i%4;v=[r.randrange(3) for _ in range(4)];u=v.copy();u[axis]=(v[axis]+r.randrange(1,3))%3
  p=[r.choice(pools[j][v[j]]) for j in range(4)];q=p.copy();q[axis]=r.choice(pools[axis][u[axis]])
  order=list(range(4));r.shuffle(order)
  prefix=r.choice(["NAV","Navigation request","Lentopyyntö"])
  for z,y in ((p,v),(q,u)):
   rows.append(dict(text=prefix+": "+", ".join(z[j] for j in order),target=y,pair=i,axis=axis))
 return rows
def main():
 lex={};ambiguous=set()
 for axis,pool in enumerate(TRAIN):
  for value,words in enumerate(pool):
   for word in words:
    k=word.lower().strip()
    if k in lex and lex[k]!=(axis,value):ambiguous.add(k)
    lex[k]=(axis,value)
 for k in ambiguous:del lex[k]
 for pool in (DEVELOP,FINAL_NEW):
  assert not any(w.lower() in lex for a in pool for v in a for w in v)
 (ROOT/"dictionary.tsv").write_text("".join(f"{a}\t{v}\t{w}\n" for w,(a,v) in sorted(lex.items())))
 dev=pairs(128,20261401,DEVELOP);final=pairs(384,20261402,FINAL_NEW)
 invalid=[]
 for i,row in enumerate(pairs(64,20261403,TRAIN)[::2]):
  prefix,body=row["text"].split(": ",1);clauses=body.split(", ")
  # Contradictory *exact* duplicated axis, unknown, negation, malformed form.
  for altered in ([clauses[0],clauses[0],clauses[2],clauses[3]],["qzxv unrecognized",*clauses[1:]],["never "+clauses[0],*clauses[1:]],clauses[:3]):
   invalid.append(dict(text=prefix+": "+", ".join(altered),target=None))
 (ROOT/"cohorts.json").write_text(json.dumps(dict(development=dev,final=final,invalid=invalid),ensure_ascii=False,separators=(",",":"))+"\n")
 print(len(lex),len(dev),len(final),len(invalid))
if __name__=="__main__":main()
