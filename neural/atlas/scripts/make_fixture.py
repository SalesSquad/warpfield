#!/usr/bin/env python3
"""Deterministic synthetic geometry fixture ONLY. Not Living Atlas geometry."""
from pathlib import Path
import hashlib,itertools,json,struct
ROOT=Path(__file__).resolve().parents[1]/"fixtures"
ROOT.mkdir(exist_ok=True)
positions=list(itertools.product([-1.0,1.0],repeat=3))
# Full cube faces, valid renderable GLB, one shared mesh.
indices=[0,2,3,0,3,1,4,5,7,4,7,6,0,1,5,0,5,4,2,6,7,2,7,3,0,4,6,0,6,2,1,3,7,1,7,5]
bin=b"".join(struct.pack("<3f",*p) for p in positions)+struct.pack("<"+"H"*len(indices),*indices)
d={"asset":{"version":"2.0","generator":"warp-atlas synthetic fixture"},"scene":0,"scenes":[{"nodes":[0,1,3,4,5,6]}],"nodes":[
 {"name":"Wall","mesh":0,"scale":[1,5,5]},
 {"name":"Parent","translation":[20,0,0],"children":[2]},
 {"name":"NestedProxy","mesh":0,"translation":[3,2,-1],"rotation":[0,0,0.7071067811865476,0.7071067811865476],"scale":[2,1,1]},
 {"name":"Start","translation":[-8,0,0]},
 {"name":"Entry","translation":[-3,0,-8]},
 {"name":"Exit","translation":[3,0,-8]},
 {"name":"Goal","translation":[8,0,0]}],
 "meshes":[{"primitives":[{"attributes":{"POSITION":0},"indices":1}]}],
 "accessors":[{"bufferView":0,"componentType":5126,"count":8,"type":"VEC3","min":[-1,-1,-1],"max":[1,1,1]},{"bufferView":1,"componentType":5123,"count":len(indices),"type":"SCALAR"}],
 "bufferViews":[{"buffer":0,"byteOffset":0,"byteLength":96,"target":34962},{"buffer":0,"byteOffset":96,"byteLength":len(indices)*2,"target":34963}],"buffers":[{"byteLength":len(bin)}]}

def encode(d,bin):
    j=json.dumps(d,separators=(",",":"),sort_keys=True).encode();j+=b" "*((-len(j))%4);bin+=b"\0"*((-len(bin))%4)
    body=struct.pack("<II",len(j),0x4E4F534A)+j+struct.pack("<II",len(bin),0x004E4942)+bin
    return struct.pack("<4sII",b"glTF",2,len(body)+12)+body
raw=encode(d,bin);(ROOT/"synthetic-obstacle.glb").write_bytes(raw)
m={"schema":"warpfield.atlas-import.v1","source_repository":"fixture/warp-atlas","source_revision":"0"*40,"asset_path":"fixtures/synthetic-obstacle.glb","asset_sha256":hashlib.sha256(raw).hexdigest(),"scene_index":0,"axis_map":[1,2,3],"units_per_meter":{"numerator":1,"denominator":1},"origin_fixed":[0,0,0],"collidable_nodes":[0,2],"ignored_nodes":[],"destinations":[{"id":k,"label":k.title(),"node":i} for k,i in [("start",3),("entry",4),("exit",5),("goal",6)]],"link_policy":"authored","links":[["start","entry"],["entry","exit"],["exit","goal"],["start","goal"]]}
(ROOT/"synthetic-mapping.json").write_text(json.dumps(m,indent=2,sort_keys=True)+"\n")
