//! Synthetic-only qualification of incumbent WarpFusion schedule memo + vendored SAMPO integer score.
use warp_wasm::survey_schedule::{Schedule, ScheduleMemo, compile};
use sampo_math::integer::{dot_i16,dot_i32};
use std::time::Instant;
const N:usize=16;
type State=([i32;N],[i32;N]);
type Row=(u32,State,i64);
fn initial(id:u32)->State { (std::array::from_fn(|i| ((id*17+i as u32*31)%257) as i32),[0;N]) }
fn amounts(id:u32,tick:u32,i:usize,action:u32)->(i32,i32) {
    (((id+tick*13+i as u32*19+action*5)%37) as i32,
     ((id*3+tick*7+i as u32*11+action*3)%29) as i32)
}
fn step(s:&mut State,id:u32,tick:u32, action:u32) {
    for i in 0..N {
        let (inflow,demand)=amounts(id,tick,i,action);
        let available=s.0[i]+inflow;
        let served=available.min(demand);
        s.0[i]=(available-served).min(256);
        s.1[i]+=served;
    }
}
fn weight(id:u32)->[i32;2*N] { std::array::from_fn(|i| ((id+i as u32*7)%23) as i32-11) }
fn score(s:&State,w:&[i32;2*N])->i64 {
    let v:[i16;2*N]=std::array::from_fn(|i| i16::try_from(if i<N{s.0[i]}else{s.1[i-N]}).unwrap());
    let score=dot_i16(&v,w).unwrap();
    let wide:[i32;2*N]=v.map(i32::from);
    assert_eq!(i128::from(score),dot_i32(&wide,w).unwrap());
    score
}
fn direct(id:u32,h:u32,q:u32,mask:u32,w:&[i32;2*N])->Vec<Row> {
    let mut result=Vec::new();
    for d in 0..h/q { if mask&(1<<d)==0 {continue}
        let mut s=initial(id);
        for t in 0..h { let action=if t<d*q {0}else{d+1};
            for i in 0..N {
                // Independent direct recurrence (does not call candidate step or score).
                let x=(id+13*t+19*i as u32+5*action)%37;
                let need=(3*id+7*t+11*i as u32+3*action)%29;
                let available=s.0[i]+x as i32;
                let delivered=if available<need as i32{available}else{need as i32};
                let remaining=available-delivered;
                s.0[i]=if remaining>256{256}else{remaining};
                s.1[i]+=delivered;
            }
        }
        let mut val=0i64;
        for i in 0..N {val+=s.0[i] as i64*w[i] as i64+s.1[i] as i64*w[N+i] as i64;}
        result.push((d*q,s,val));
    }
    result
}
fn fused(id:u32,p:&Schedule,w:&[i32;2*N])->(Vec<Row>,u64) {
    let mut prefix=initial(id); let mut last=0; let mut calls=0;
    let mut rows=Vec::new();
    for b in &p.branches {
        assert_eq!(last+b.shared_steps*p.quantum,b.delay);
        for t in last..b.delay {step(&mut prefix,id,t,0);calls+=1;}
        let mut s=prefix;
        for t in b.delay..b.delay+b.branch_steps*p.quantum {step(&mut s,id,t,b.delay/p.quantum+1);calls+=1;}
        let val=score(&s,w);
        rows.push((b.delay,s,val)); last=b.delay;
    }
    assert_eq!(calls,u64::from(p.actual_ticks));
    (rows,calls)
}
fn quantiles(xs:&mut [u128])->(u128,u128) {xs.sort_unstable();(xs[(xs.len()-1)/2],xs[(xs.len()*95).div_ceil(100)-1])}
fn choose(rows:&[Row])->(i64,u32) { rows.iter().map(|r|(r.2,std::cmp::Reverse(r.0))).max().map(|(s,d)|(s,d.0)).unwrap() }
#[test]
fn compound_resource_worlds_exact() {
    // All four regimes are fixed before executing the two implementations.
    let unique_masks:Vec<u32>=(1u32..=65535).filter(|m|m.count_ones()<=8).take(3072).collect();
    let medium:Vec<u32>=(1u32..=65535).filter(|m|m.count_ones()==4).take(16).collect();
    let dense:Vec<u32>=(1u32..=65535).rev().filter(|m|m.count_ones()==8).take(32).collect();
    let mut grand_worlds=0;let mut grand_branches=0u64;let mut grand_dense=0u64;let mut grand_fused=0u64;
    let mut digest=0u64;
    for regime in 0..4 {
        let mut memo=ScheduleMemo::default();
        let mut dense_ns=Vec::new();let mut cold_ns=Vec::new();let mut warm_ns=Vec::new();
        let mut dense_ticks=0u64;let mut fused_ticks=0u64;let mut branches=0u64;
        let mut tied=0u64;
        for j in 0..3072usize {
            let id=(regime*3072+j) as u32;
            let (q,mask)=match regime {0=>(7,1u32<<(j%8)),1=>(7,medium[j%16]),2=>(7,dense[j%32]),_=>([1,7,12][j%3],unique_masks[j])};
            let h=16*q; let w=weight(id);
            let mut reference=Vec::new(); let mut cold=(Vec::new(),0u64); let mut warm=(Vec::new(),0u64);
            // Rotate the measured order; do not time comparison or input generation.
            for k in 0..3 {
                let t=Instant::now();
                match (k+j)%3 {
                    0=>{reference=direct(id,h,q,mask,&w);dense_ns.push(t.elapsed().as_nanos());},
                    1=>{let mut empty=ScheduleMemo::default();let p=empty.compile(h,q,mask).unwrap();cold=fused(id,&p,&w);cold_ns.push(t.elapsed().as_nanos());assert_eq!(empty.stats(),(0,1,1));},
                    _=>{let p=memo.compile(h,q,mask).unwrap();warm=fused(id,&p,&w);warm_ns.push(t.elapsed().as_nanos());},
                }
            }
            assert_eq!(cold,warm);assert_eq!(reference,warm.0);
            let chosen=choose(&reference);assert_eq!(chosen,choose(&warm.0));
            tied+=u64::from(reference.iter().filter(|r|r.2==chosen.0).count()>1);
            let branch_count=reference.len() as u64;
            branches+=branch_count;dense_ticks+=u64::from(h)*branch_count;fused_ticks+=warm.1;
            for (delay,s,val) in &reference {digest=digest.rotate_left(11).wrapping_add(*delay as u64).wrapping_add(*val as u64);for x in s.0.iter().chain(&s.1){digest=digest.rotate_left(7).wrapping_add(*x as u64);}}
        }
        let (hits,misses,retained)=memo.stats();
        assert_eq!(hits+misses,3072);
        let expected_keys=[8,16,32,3072][regime];assert_eq!(misses,expected_keys);assert_eq!(retained,expected_keys.min(32));
        println!("COMPOUND regime={regime} worlds=3072 branches={branches} dense_ticks={dense_ticks} fused_ticks={fused_ticks} ties={tied} hits={hits} misses={misses} retained={retained} dense_ns={:?} cold_ns={:?} warm_ns={:?}",quantiles(&mut dense_ns),quantiles(&mut cold_ns),quantiles(&mut warm_ns));
        grand_worlds+=3072;grand_branches+=branches;grand_dense+=dense_ticks;grand_fused+=fused_ticks;
    }
    let mut m=ScheduleMemo::default();let original=m.compile(112,7,15).unwrap();
    for (h,q,mask) in [(0,7,15),(112,0,15),(112,7,0),(112,7,1<<16),(113,7,15),(112,7,511)] {assert!(m.compile(h,q,mask).is_err());}
    assert_eq!(m.compile(112,7,15).unwrap(),original);
    for invalid in [dot_i16(&[],&[]),dot_i16(&[1,2],&[3])] {assert!(invalid.is_err());}
    assert_eq!(compile(112,7,15).unwrap(),original);
    assert_eq!(grand_worlds,12288);
    println!("COMPOUND TOTAL worlds={grand_worlds} branches={grand_branches} dense_ticks={grand_dense} fused_ticks={grand_fused} avoided={} digest={digest:016x} controls=8",grand_dense-grand_fused);
}
