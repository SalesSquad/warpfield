mod semantic;
use semantic::{Atom,Compiler};
use std::io::{self,BufRead};
fn main(){
 let args:Vec<_>=std::env::args().collect();
 let lex=std::fs::read_to_string(&args[1]).unwrap();
 let atoms=lex.lines().map(|l|{let v:Vec<_>=l.split('\t').collect();Atom{axis:v[0].parse().unwrap(),value:v[1].parse().unwrap(),phrase:v[2].into()}}).collect();
 let c=Compiler::new(atoms,args[2].parse().unwrap(),args[3].parse().unwrap()).unwrap();
 for l in io::stdin().lock().lines(){let l=l.unwrap();match c.compile(&l){Some(p)=>{assert!(c.verify(&l,&p));println!("{}{}{}{}\t{}\t{}",p.targets[0],p.targets[1],p.targets[2],p.targets[3],p.score,p.runner_up)},None=>println!("-")}}
}
