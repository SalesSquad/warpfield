#!/usr/bin/env python3
"""Inventory actual GLB scene indices and static/dynamic mesh classifications.
Never assigns invented destinations, collision semantics or source provenance.
"""
import argparse,hashlib,json
from pathlib import Path
from import_living_atlas import read_bounded,MAX_GLB,require,glb,active_nodes

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--glb',type=Path,required=True);p.add_argument('--sha256',required=True);p.add_argument('--scene',type=int,required=True);a=p.parse_args()
    raw=read_bounded(a.glb,MAX_GLB);h=hashlib.sha256(raw).hexdigest();require(h==a.sha256,'source GLB SHA256 mismatch')
    d,_=glb(raw);nodes,world,dynamic=active_nodes(d,a.scene)
    report={'schema':'warpfield.atlas-inventory.v1','assetSha256':h,'sceneIndex':a.scene,'activeNodes':len(world),'meshNodes':[],'otherNodes':[],'qualification':'Observed source indices and transform flags only. No authored POI/collider meaning inferred.'}
    for i,m in sorted(world.items()):
        n=nodes[i];r={'node':i,'name':n.get('name',''),'dynamicOrUnsupported':dynamic[i],'translationM':[float(m[k][3]) for k in range(3)]}
        if 'mesh' in n:r['mesh']=n['mesh'];report['meshNodes'].append(r)
        else:report['otherNodes'].append(r)
    print(json.dumps(report,indent=2,ensure_ascii=False))
if __name__=='__main__':main()
