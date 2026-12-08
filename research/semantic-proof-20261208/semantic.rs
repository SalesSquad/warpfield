//! Research-only bounded semantic proof compiler. No actuator or product wiring.
use std::collections::{BTreeSet,BTreeMap};
#[derive(Clone,Debug,PartialEq,Eq)]
pub struct Atom {pub axis:usize,pub value:u8,pub phrase:String}
#[derive(Clone,Debug,PartialEq,Eq)]
pub struct Witness {pub clause:String,pub prototype:String,pub axis:usize,pub value:u8,pub score:u32}
#[derive(Clone,Debug,PartialEq,Eq)]
pub struct Certificate {pub targets:[u8;4],pub witnesses:Vec<Witness>,pub score:u32,pub runner_up:u32}
pub fn normalize(s:&str)->String{
    let mut out=String::new();let mut space=false;
    for c in s.chars().flat_map(char::to_lowercase){
        if c.is_alphanumeric(){if space&&!out.is_empty(){out.push(' ')}out.push(c);space=false;}
        else{space=true;}
    }
    out
}
fn grams(s:&str)->BTreeSet<String>{
    let mut g=BTreeSet::new();
    for word in s.split_whitespace(){
        let chars:Vec<_>=format!("^{word}$").chars().collect();
        for n in [2,3,4]{for w in chars.windows(n){g.insert(w.iter().collect());}}
    }
    g
}
pub fn similarity(a:&str,b:&str)->u32{
    if a==b{return 1000}
    let a=grams(a);let b=grams(b);
    if a.is_empty()||b.is_empty(){return 0}
    (2000*a.intersection(&b).count()/(a.len()+b.len())).min(999) as u32
}
pub struct Compiler {atoms:Vec<Atom>, grams:Vec<BTreeSet<String>>, pub min_score:u32,pub min_gap:u32}
impl Compiler {
    pub fn new(mut atoms:Vec<Atom>,min_score:u32,min_gap:u32)->Result<Self,&'static str>{
        if atoms.is_empty()||atoms.len()>1024||min_score==0||min_score>1000||min_gap==0||min_gap>4000{return Err("limits")}
        let mut unique=BTreeMap::new();
        for a in &mut atoms{
            a.phrase=normalize(&a.phrase);
            if a.axis>=4||a.value>=3||a.phrase.is_empty()||a.phrase.chars().count()>80{return Err("atom")}
            if unique.insert(a.phrase.clone(),(a.axis,a.value)).is_some_and(|v|v!=(a.axis,a.value)){return Err("ambiguous_dictionary")}
        }
        atoms.sort_by(|a,b|(&a.phrase,a.axis,a.value).cmp(&(&b.phrase,b.axis,b.value)));
        let grams=atoms.iter().map(|a|grams(&a.phrase)).collect();
        Ok(Self{atoms,grams,min_score,min_gap})
    }
    fn clauses(&self,text:&str)->Option<Vec<String>>{
        if text.chars().count()>240||text.contains(['\n','\r',';']){return None}
        let (prefix,body)=text.split_once(':')?;
        if !matches!(normalize(prefix).as_str(),"nav"|"navigation request"|"lentopyyntö"){return None}
        if !body.chars().all(|c|c.is_alphabetic()||c==' '||c==','||c=='-'){return None}
        let clauses:Vec<_>=body.split(',').map(normalize).collect();
        if clauses.len()!=4||clauses.iter().any(|x|x.is_empty()||x.chars().count()>80){return None}
        // No composition of unverified negation, correction, time or condition.
        for c in &clauses{
            let tokens=c.split_whitespace().collect::<Vec<_>>();
            if tokens.iter().any(|w|matches!(*w,"not"|"never"|"avoid"|"if"|"unless"|"then"|"instead"|"actually"|"no"|"ei"|"älä"|"jos"|"paitsi"|"sitten"|"vaan"|"or"|"and"|"versus"|"but"|"except"|"without"|"before"|"after"|"until"|"maybe"|"perhaps"|"some"|"point"|"later"|"otherwise"|"followed"|"into"|"tai"|"vai"|"ja"|"mutta"|"ilman"|"ennen"|"jälkeen"|"ehkä"|"myöhemmin"|"kun"|"mikäli")) && !self.atoms.iter().any(|a|a.phrase==*c){return None}
            // Exact token anchors on an axis may not disagree, even if a
            // high-similarity longer clause would otherwise hide the conflict.
            if !self.atoms.iter().any(|a|a.phrase==*c){
                for axis in 0..4{
                    let mut values=BTreeSet::new();
                    for token in &tokens{
                        let meanings:BTreeSet<_>=self.atoms.iter().filter(|a|a.phrase==*token).map(|a|(a.axis,a.value)).collect();
                        if meanings.len()==1{let (k,v)=*meanings.first().unwrap();if k==axis{values.insert(v);}}
                    }
                    if values.len()>1{return None}
                }
            }
        }
        Some(clauses)
    }
    fn evidence(&self,clauses:&[String])->Vec<Vec<Witness>>{
        clauses.iter().map(|clause|{
            // Exact known clauses are locked; a contradictory exact command
            // cannot be reassigned to a different axis by approximate matching.
            if let Some(a)=self.atoms.iter().find(|a|a.phrase==*clause){
                return vec![Witness{clause:clause.clone(),prototype:a.phrase.clone(),axis:a.axis,value:a.value,score:1000}]
            }
            let cg=grams(clause);
            let mut best:BTreeMap<(usize,u8),Witness>=BTreeMap::new();
            for (a,ag) in self.atoms.iter().zip(&self.grams){
                let s=if cg.is_empty()||ag.is_empty(){0}else{(2000*cg.intersection(ag).count()/(cg.len()+ag.len())).min(999) as u32};
                let w=Witness{clause:clause.clone(),prototype:a.phrase.clone(),axis:a.axis,value:a.value,score:s};
                let k=(a.axis,a.value);
                if best.get(&k).is_none_or(|old|s>old.score){best.insert(k,w);}
            }
            best.into_values().collect()
        }).collect()
    }
    pub fn compile(&self,text:&str)->Option<Certificate>{
        let clauses=self.clauses(text)?;let ev=self.evidence(&clauses);
        // Keep best witness for each complete semantic vector, not each permutation.
        let mut ranked:BTreeMap<[u8;4],(u32,Vec<Witness>)>=BTreeMap::new();
        fn walk(ev:&[Vec<Witness>],i:usize,used:u8,targets:[u8;4],score:u32,path:&mut Vec<Witness>,ranked:&mut BTreeMap<[u8;4],(u32,Vec<Witness>)>,floor:u32){
            if i==4{
                if ranked.get(&targets).is_none_or(|old|score>old.0){ranked.insert(targets,(score,path.clone()));}
                return
            }
            for w in &ev[i]{
                if w.score<floor||used&(1<<w.axis)!=0{continue}
                let mut t=targets;t[w.axis]=w.value;path.push(w.clone());
                walk(ev,i+1,used|(1<<w.axis),t,score+w.score,path,ranked,floor);path.pop();
            }
        }
        walk(&ev,0,0,[0;4],0,&mut Vec::new(),&mut ranked,self.min_score);
        let mut rows:Vec<_>=ranked.into_iter().collect();rows.sort_by(|a,b|b.1.0.cmp(&a.1.0).then(a.0.cmp(&b.0)));
        let (targets,(score,witnesses))=rows.first()?.clone();
        let runner_up=rows.get(1).map(|r|r.1.0).unwrap_or(0);
        if score-runner_up<self.min_gap{return None}
        Some(Certificate{targets,witnesses,score,runner_up})
    }
    /// Independent exhaustive assignment check: enumerate 81 target vectors
    /// and all 24 clause-to-axis permutations; do not call compile().
    pub fn verify(&self,text:&str,c:&Certificate)->bool{
        let Some(clauses)=self.clauses(text) else{return false};
        if c.witnesses.len()!=4{return false}
        let mut seen=0u8;let mut total=0;
        for (i,w) in c.witnesses.iter().enumerate(){
            if w.axis>=4||w.value>=3||w.clause!=clauses[i]||seen&(1<<w.axis)!=0||c.targets[w.axis]!=w.value||!self.atoms.iter().any(|a|a.axis==w.axis&&a.value==w.value&&a.phrase==w.prototype)||w.score!=similarity(&w.clause,&w.prototype)||w.score<self.min_score{return false}
            seen|=1<<w.axis;total+=w.score;
        }
        if total!=c.score{return false}
        let ev=self.evidence(&clauses);
        let mut best=0;let mut other=0;
        for j in 0..81{
            let t=[(j%3) as u8,((j/3)%3) as u8,((j/9)%3) as u8,((j/27)%3) as u8];
            let mut max=0;
            for a in 0..4{for b in 0..4{for d in 0..4{for e in 0..4{
                let axes=[a,b,d,e];if a==b||a==d||a==e||b==d||b==e||d==e{continue}
                let scores:Vec<_>=axes.iter().enumerate().map(|(i,&k)|ev[i].iter().find(|w|w.axis==k&&w.value==t[k]).map(|w|w.score).unwrap_or(0)).collect();
                if scores.iter().all(|&x|x>=self.min_score){max=max.max(scores.iter().sum())}
            }}}}
            if t==c.targets{best=max}else{other=other.max(max)}
        }
        c.score==best&&c.runner_up==other&&best>=other&&best-other>=self.min_gap
    }
}
#[cfg(test)]
mod tests{
use super::*;
fn fixture()->Compiler{Compiler::new(vec![
    Atom{axis:0,value:0,phrase:"turn left".into()},Atom{axis:0,value:2,phrase:"turn right".into()},
    Atom{axis:1,value:0,phrase:"descend".into()},Atom{axis:1,value:2,phrase:"climb".into()},
    Atom{axis:2,value:0,phrase:"amber".into()},Atom{axis:2,value:2,phrase:"violet".into()},
    Atom{axis:3,value:0,phrase:"calm".into()},Atom{axis:3,value:2,phrase:"mysterious".into()}],600,100).unwrap()}
#[test]fn certificate_and_edit(){let c=fixture();let t="NAV: turn left, descend, amber, calm";let p=c.compile(t).unwrap();assert_eq!(p.targets,[0;4]);assert!(c.verify(t,&p));let t2="NAV: turn right, descend, amber, calm";let q=c.compile(t2).unwrap();assert_eq!(q.targets,[2,0,0,0]);assert!(c.verify(t2,&q));assert!(!c.verify(t2,&p));}
#[test]fn refuse_and_tamper(){let c=fixture();for t in ["NAV: turn left, turn right, amber, calm","NAV: never turn left, descend, amber, calm","NAV: gibberish, descend, amber, calm","NAV: turn left, descend, amber","NAV: turn left, descend, amber, calm; climb"]{assert!(c.compile(t).is_none(),"{t}")}let t="NAV: turn left, descend, amber, calm";let mut p=c.compile(t).unwrap();p.witnesses[0].score-=1;assert!(!c.verify(t,&p));}
#[test]fn duplicate_dictionary(){assert!(Compiler::new(vec![Atom{axis:0,value:0,phrase:"left".into()},Atom{axis:0,value:2,phrase:"LEFT".into()}],500,100).is_err());}
}
