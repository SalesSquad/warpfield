//! Canonical Atlas pack adapter. V7 Flight remains the only physical authority.
//! Every accepted transition is checked against the admitted static geometry.
//! Explicit pack install and commit; no autonomous install or source guess.
use crate::{FLIGHT, live_pose};
use crate::atlas_binding::{compile_atlas_mission,verify_atlas_mission,CompiledAtlasMission,MissionContract};
use std::cell::RefCell;
use warp_atlas::{Atlas,QueryStats,MAX_BYTES};
use warp_core::Pose;
thread_local!{
 static ATLAS:RefCell<Option<Atlas>>=const{RefCell::new(None)};
 static BYTES:RefCell<Vec<u8>>=const{RefCell::new(Vec::new())};
 static PENDING:RefCell<Option<Pending>>=const{RefCell::new(None)};
}
struct Pending{mission:CompiledAtlasMission,cursor:usize,expected:u64,active:bool,done:bool}
pub(crate)fn reset(){ATLAS.with(|s|*s.borrow_mut()=None);BYTES.with(|s|s.borrow_mut().clear());PENDING.with(|s|*s.borrow_mut()=None);}
pub(crate)fn installed()->bool{ATLAS.with(|a|a.borrow().is_some())}
pub(crate)fn permit(p:Pose,q:Pose)->bool{
 ATLAS.with(|a|a.borrow().as_ref().is_none_or(|a|a.collides(p.position,q.position,1024,&mut QueryStats::default()).is_ok_and(|blocked|!blocked)))
}
#[unsafe(no_mangle)]pub extern "C" fn wf_atlas_load_begin(n:i32)->i32{
 if !(1..=MAX_BYTES as i32).contains(&n)||PENDING.with(|p|p.borrow().as_ref().is_some_and(|p|p.active)){return 0}
 BYTES.with(|b|*b.borrow_mut()=vec![0;n as usize]);1
}
#[unsafe(no_mangle)]pub extern "C" fn wf_atlas_load_byte(i:i32,v:i32)->i32{
 if !(0..=255).contains(&v){return 0}BYTES.with(|b|{let mut b=b.borrow_mut();let Some(x)=b.get_mut(i as usize)else{return 0};*x=v as u8;1})
}
#[unsafe(no_mangle)]pub extern "C" fn wf_atlas_install()->i32{
 if PENDING.with(|p|p.borrow().as_ref().is_some_and(|p|p.active)){return 0}
 let Some(a)=BYTES.with(|b|Atlas::from_bytes(&b.borrow()).ok())else{return 0};
 let Some(p)=live_pose()else{return 0};
 if !a.collides(p.position,p.position,1024,&mut QueryStats::default()).is_ok_and(|v|!v){return 0}
 // The existing demo scene and Atlas use disjoint authority modes.
 if crate::wf_scene_clear()!=1{return 0}
 ATLAS.with(|x|*x.borrow_mut()=Some(a));PENDING.with(|p|*p.borrow_mut()=None);BYTES.with(|b|b.borrow_mut().clear());1
}
#[unsafe(no_mangle)]pub extern "C" fn wf_atlas_count()->i32{
 ATLAS.with(|a|a.borrow().as_ref().map_or(0,|a|a.destinations().len() as i32))
}
#[unsafe(no_mangle)]pub extern "C" fn wf_atlas_plan(i:i32)->i32{
 if PENDING.with(|p|p.borrow().as_ref().is_some_and(|p|p.active)){return 0}
 PENDING.with(|p|*p.borrow_mut()=None);
 let result=ATLAS.with(|a|{
  let a=a.borrow();let a=a.as_ref()?;let goal=a.destinations().get(i as usize)?;
  FLIGHT.with(|f|{let f=f.borrow();let f=f.as_ref()?;
   let c=MissionContract{atlas:a.identity(),start_digest:f.digest(),clearance:1024,waypoint_tolerance:2500,max_arrival_speed:300};
   let m=compile_atlas_mission(a,&f.snapshot(),&goal.id,c).ok()?;
   if m.commands.is_empty(){return None}
   Some(Pending{expected:m.contract.start_digest,mission:m,cursor:0,active:false,done:false})
  })
 });
 PENDING.with(|p|{*p.borrow_mut()=result;i32::from(p.borrow().is_some())})
}
#[unsafe(no_mangle)]pub extern "C" fn wf_atlas_get(f:i32)->i64{
 PENDING.with(|p|p.borrow().as_ref().map_or(-1,|p|match f{
 0=>p.mission.commands.len()as i64,1=>p.mission.contract.start_digest as i64,2=>p.mission.expected_end_digest as i64,
 3=>p.mission.route.waypoints.len()as i64,4=>p.mission.candidate_ticks as i64,5=>p.cursor as i64,6=>i64::from(p.active),7=>i64::from(p.done),_=>-1}))
}
#[unsafe(no_mangle)]pub extern "C" fn wf_atlas_waypoint(i:i32,f:i32)->i64{
 PENDING.with(|p|p.borrow().as_ref().and_then(|p|p.mission.route.waypoints.get(i as usize)).and_then(|v|v.get(f as usize)).copied().unwrap_or(i64::MIN))
}
#[unsafe(no_mangle)]pub extern "C" fn wf_atlas_commit(start:i64,end:i64)->i32{
 PENDING.with(|p|{
  let mut p=p.borrow_mut();let Some(p)=p.as_mut()else{return 0};
  if p.active||p.done||p.cursor!=0||p.mission.contract.start_digest!=start as u64||p.mission.expected_end_digest!=end as u64{return 0}
  let ok=ATLAS.with(|a|{let a=a.borrow();let Some(a)=a.as_ref()else{return false};
   FLIGHT.with(|f|{let f=f.borrow();let Some(f)=f.as_ref()else{return false};f.digest()==start as u64&&verify_atlas_mission(a,&f.snapshot(),&p.mission).is_ok()})
  });if !ok{return 0}p.active=true;1
 })
}
#[unsafe(no_mangle)]pub extern "C" fn wf_atlas_step()->i32{
 PENDING.with(|p|{
  let mut p=p.borrow_mut();let Some(p)=p.as_mut()else{return 0};
  if !p.active{return 0}let Some(c)=p.mission.commands.get(p.cursor).copied()else{return 0};
  let r=FLIGHT.with(|f|{
   let mut f=f.borrow_mut();let f=f.as_mut()?;
   if f.digest()!=p.expected{return None}
   let before=f.pose().ok()?;let after=warp_core::predict_pose(before,c).ok()?;
   if !permit(before,after)||!crate::world_program::permit(before,after){return None}
   f.apply(c).ok()
  });
  let Some(r)=r else{p.active=false;return 0};
  p.expected=r.after_digest;p.cursor+=1;
  if p.cursor==p.mission.commands.len(){p.active=false;p.done=p.expected==p.mission.expected_end_digest;if !p.done{return 0}}
  1
 })
}
#[unsafe(no_mangle)]pub extern "C" fn wf_atlas_cancel(){PENDING.with(|p|*p.borrow_mut()=None)}

#[cfg(test)]
mod tests{
 use super::*;
 #[test]fn recovered_pack_admission_is_atomic(){
  crate::wf_init();
  let raw=include_bytes!("../../warp-atlas/tests/fixtures/world.wfa");
  assert_eq!(wf_atlas_load_begin(raw.len()as i32),1);
  for(i,b)in raw.iter().enumerate(){assert_eq!(wf_atlas_load_byte(i as i32,*b as i32),1)}
  let before=crate::wf_get(10);
  let result=wf_atlas_install();
  // Fixture spawn may be inside the wall; installation must never move ship.
  assert_eq!(crate::wf_get(10),before);
  if result==1{assert!(wf_atlas_count()>0);assert_eq!(crate::wf_scene_install(1,0,0,0),0);}
  assert_eq!(wf_atlas_load_begin(10),1);assert_eq!(wf_atlas_install(),0);
  assert_eq!(crate::wf_get(10),before);
 }
}
