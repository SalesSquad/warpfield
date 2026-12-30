#!/usr/bin/env python3
"""Install the tested atlas crate and unqualified V6 binding into a clean owner checkout.
Dry-run by default; exact caller-verified HEAD required. Never commits, pushes or deploys.
Run owning Cargo/WASM/browser tests after applying; this script does not claim integration.
"""
from __future__ import annotations
import argparse,json,re,shutil,subprocess,tomllib
from pathlib import Path
# The original recovered overlay payload is retained once in research.
ROOT=Path(__file__).resolve().parents[3]/'research/living-atlas-overlay-20261202'

def check(ok,msg):
    if not ok:raise ValueError(msg)

def git(repo,*args):
    return subprocess.check_output(['git','-C',str(repo),*args],text=True).strip()

def prepare(repo,head):
    check(re.fullmatch(r'[0-9a-f]{40}',head),'expected exact git SHA required')
    check(git(repo,'rev-parse','--show-toplevel')==str(repo),'repo must be checkout root')
    check(git(repo,'rev-parse','HEAD')==head,'HEAD differs from reviewed source')
    check(not git(repo,'status','--porcelain'),'owning checkout must be clean')
    cargo=repo/'Cargo.toml';wasm_cargo=repo/'crates/warp-wasm/Cargo.toml';wasm=repo/'crates/warp-wasm/src/lib.rs';counter=repo/'crates/warp-wasm/src/counterfactual.rs';core=repo/'crates/warp-core/src/lib.rs'
    for p in (cargo,wasm_cargo,wasm,counter,core):check(p.is_file(),f'missing existing V6 source: {p.relative_to(repo)}')
    w=cargo.read_text();m=tomllib.loads(w);members=m['workspace']['members']
    check('crates/warp-core' in members and 'crates/warp-wasm' in members and 'crates/warp-atlas' not in members,'workspace members differ')
    ws=re.search(r'(?m)^\[workspace\]\s*$',w);check(ws is not None,'workspace table not found');end=re.search(r'(?m)^\[',w[ws.end():]);stop=ws.end()+end.start() if end else len(w)
    segment=w[ws.end():stop];match=re.search(r'(?ms)(^members\s*=\s*\[)(.*?)(\])',segment);check(match is not None,'unsupported workspace member layout')
    body=match.group(2).rstrip();body+=',' if body and not body.endswith(',') else ''
    segment=segment[:match.start()]+match.group(1)+body+'\n    "crates/warp-atlas",\n'+match.group(3)+segment[match.end():]
    new_w=w[:ws.end()]+segment+w[stop:];check('crates/warp-atlas' in tomllib.loads(new_w)['workspace']['members'],'workspace edit invalid')
    wdep=wasm_cargo.read_text();deps=tomllib.loads(wdep).get('dependencies',{});check('warp-core' in deps and 'warp-atlas' not in deps,'unexpected wasm dependency state')
    check(wdep.count('[dependencies]')==1,'unsupported dependency table layout')
    new_dep=wdep.replace('[dependencies]','[dependencies]\nwarp-atlas = { path = "../warp-atlas" }',1);check(tomllib.loads(new_dep)['dependencies']['warp-atlas']['path']=='../warp-atlas','dependency edit invalid')
    s=wasm.read_text();check('pub fn input_command' in s and 'pub use counterfactual::*;' in s and 'atlas_binding' not in s,'unexpected wasm module API')
    check('pub fn goal_control(' in counter.read_text() and 'predict_pose' in core.read_text(),'V6 exact planning API not found')
    new_s=s.rstrip()+'\n\nmod atlas_binding;\npub use atlas_binding::*;\n'
    d=repo/'crates/warp-atlas';b=repo/'crates/warp-wasm/src/atlas_binding.rs';check(not d.exists() and not b.exists(),'overlay already exists')
    changes={cargo:new_w,wasm_cargo:new_dep,wasm:new_s,b:(ROOT/'integration/atlas_binding.rs').read_text()}
    return d,changes

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--repo',type=Path,required=True);p.add_argument('--expected-head',required=True);p.add_argument('--apply',action='store_true');a=p.parse_args();repo=a.repo.resolve()
    d,changes=prepare(repo,a.expected_head)
    result={'schema':'warpfield.atlas-overlay.v1','sourceHead':a.expected_head,'mode':'apply' if a.apply else 'dry-run','newCrate':str(d.relative_to(repo)),'files':[str(x.relative_to(repo)) for x in changes],'qualification':'Source overlay only; owning compilation, replay and UI integration not yet qualified.'}
    if a.apply:
        shutil.copytree(ROOT/'crates/warp-atlas',d)
        for path,text in changes.items():path.write_text(text)
    print(json.dumps(result,indent=2))
if __name__=='__main__':main()
