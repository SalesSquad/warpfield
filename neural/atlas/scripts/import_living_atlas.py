#!/usr/bin/env python3
"""Bind existing static GLB geometry and authored destinations to Warpfield.
No generated replacement world, no inference of semantic IDs or ignored colliders.
Collision representation: conservative static AABBs of decoded POSITION data.
Requires explicit mapping of all active mesh nodes. No external asset fetches.
"""
from __future__ import annotations
import argparse, hashlib, itertools, json, math, os, re, struct
from decimal import Decimal
from fractions import Fraction as Q
from pathlib import Path
import numpy as np

LIMIT = 10**12
MAX_BOXES = 200_000
MAX_POINTS = 4096
MAX_LINKS = 200_000
MAX_PACK = 32 * 1024**2
MAX_GLB = 512 * 1024**2
ID = re.compile(r"[a-z][a-z0-9-]{0,63}\Z")
HEX40 = re.compile(r"[0-9a-f]{40}\Z")
HEX64 = re.compile(r"[0-9a-f]{64}\Z")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def integer(v, lo, hi, name):
    require(type(v) is int and lo <= v <= hi, f"invalid {name}")
    return v


def number(v):
    require(type(v) in (int, float, Decimal) and math.isfinite(float(v)) and abs(v) <= 10**12, "invalid coordinate/transform number")
    if isinstance(v,Decimal):require(len(v.as_tuple().digits)<=128 and abs(v.as_tuple().exponent)<=128,"decimal precision/exponent bound")
    return Q(v)


def vector(v, n):
    require(isinstance(v, list) and len(v) == n, "invalid vector")
    return tuple(number(x) for x in v)


def xyz(p):
    require(len(p) == 3 and all(type(x) is int and -LIMIT <= x <= LIMIT for x in p), "fixed position out of bounds")
    return tuple(p)


def keys(obj, required, optional=()):
    require(isinstance(obj, dict) and set(required) <= obj.keys() <= set(required) | set(optional), "unknown or missing mapping field")


def load_json(raw):
    def unique(pairs):
        d = {}
        for k, v in pairs:
            require(k not in d, "duplicate JSON key")
            d[k] = v
        return d
    return json.loads(raw, parse_float=Decimal, parse_constant=lambda _: (_ for _ in ()).throw(ValueError("nonfinite JSON")), object_pairs_hook=unique)


def glb(raw):
    require(20 <= len(raw) <= MAX_GLB, "GLB size")
    require(struct.unpack_from("<4sII", raw) == (b"glTF", 2, len(raw)), "GLB header")
    at, chunks = 12, []
    while at < len(raw):
        require(at + 8 <= len(raw), "truncated GLB chunk")
        n, kind = struct.unpack_from("<II", raw, at)
        at += 8
        require(n % 4 == 0 and n <= len(raw) - at, "GLB chunk bounds")
        chunks.append((kind, memoryview(raw)[at:at+n])); at += n
    require(len(chunks) == 2 and chunks[0][0] == 0x4E4F534A and chunks[1][0] == 0x004E4942, "expected embedded JSON+BIN GLB")
    require(len(chunks[0][1]) <= 32 * 1024**2, "GLB JSON budget")
    d = load_json(chunks[0][1].tobytes())
    require(d.get("asset", {}).get("version") == "2.0", "glTF asset version")
    # No unknown required geometry-changing extension is silently ignored.
    ext = d.get("extensionsRequired", [])
    require(all(x.startswith("KHR_materials_") or x in ("KHR_lights_punctual", "KHR_texture_transform") for x in ext), "unsupported required GLB extension")
    b = d.get("buffers", [])
    require(len(b) == 1 and "uri" not in b[0], "external/multiple geometry buffers unsupported")
    length = integer(b[0].get("byteLength"), 0, len(chunks[1][1]), "buffer length")
    return d, chunks[1][1][:length]


def identity():
    return tuple(tuple(Q(i == j) for j in range(4)) for i in range(4))


def mm(a,b):
    return tuple(tuple(sum((a[i][k]*b[k][j] for k in range(4)), Q(0)) for j in range(4)) for i in range(4))


def transform(node):
    if "matrix" in node:
        require(not any(k in node for k in ("translation","rotation","scale")), "mixed matrix/TRS")
        v = vector(node["matrix"],16)
        m = tuple(tuple(v[4*j+i] for j in range(4)) for i in range(4))
        require(m[3] == (0,0,0,1), "non-affine matrix")
        return m
    t = vector(node.get("translation", [0,0,0]),3)
    s = vector(node.get("scale", [1,1,1]),3)
    x,y,z,w = vector(node.get("rotation", [0,0,0,1]),4)
    n = x*x+y*y+z*z+w*w
    require(n>0 and abs(n-1) <= Q(1,1000), "invalid glTF quaternion")
    k = Q(2)/n
    r = ((1-k*(y*y+z*z),k*(x*y-z*w),k*(x*z+y*w)),
         (k*(x*y+z*w),1-k*(x*x+z*z),k*(y*z-x*w)),
         (k*(x*z-y*w),k*(y*z+x*w),1-k*(x*x+y*y)))
    return tuple(tuple(r[i][j]*s[j] for j in range(3))+(t[i],) for i in range(3))+((Q(0),Q(0),Q(0),Q(1)),)


def apply(m,p):
    return tuple(sum((m[i][j]*p[j] for j in range(3)),m[i][3]) for i in range(3))


def active_nodes(d,scene):
    nodes=d.get("nodes",[])
    require(isinstance(nodes,list) and len(nodes)<=MAX_BOXES*2, "node budget")
    scenes=d.get("scenes",[]);integer(scene,0,len(scenes)-1,"scene index")
    animated={c.get("target",{}).get("node") for a in d.get("animations",[]) for c in a.get("channels",[])}
    world={}; dynamic={}; stack=[(i,identity(),False,0) for i in reversed(scenes[scene].get("nodes",[]))]
    while stack:
        i,parent,inherited,depth=stack.pop()
        integer(i,0,len(nodes)-1,"node index");require(i not in world and depth<=64,"cycle, multi-parent or too-deep scene")
        n=nodes[i];m=mm(parent,transform(n));world[i]=m
        dynamic[i]=inherited or i in animated or "skin" in n or bool(n.get("weights")) or any(k!="KHR_lights_punctual" for k in n.get("extensions",{}))
        require(all(abs(x)<=10**18 for row in m for x in row), "world transform exceeds bounds")
        stack.extend((j,m,dynamic[i],depth+1) for j in reversed(n.get("children",[])))
    return nodes,world,dynamic


def position_bounds(d,buf,index):
    access=d.get("accessors",[]);a=access[integer(index,0,len(access)-1,"POSITION accessor")]
    require(a.get("type")=="VEC3" and a.get("componentType")==5126 and not a.get("normalized",False) and "sparse" not in a, "unsupported POSITION encoding")
    views=d.get("bufferViews",[]);v=views[integer(a.get("bufferView"),0,len(views)-1,"POSITION view")]
    require(v.get("buffer")==0 and "EXT_meshopt_compression" not in v.get("extensions",{}),"unsupported compressed/external view")
    count=integer(a.get("count"),1,20_000_000,"vertex count")
    stride=integer(v.get("byteStride",12),12,252,"stride");require(stride%4==0,"unaligned stride")
    off=integer(v.get("byteOffset",0),0,len(buf),"view offset");size=integer(v.get("byteLength"),0,len(buf)-off,"view size")
    local=integer(a.get("byteOffset",0),0,size,"accessor offset")
    require((off+local)%4==0 and local+(count-1)*stride+12<=size,"POSITION range/alignment")
    # Read actual positions, not self-reported accessor min/max metadata.
    arr=np.ndarray((count,3),dtype="<f4",buffer=buf,offset=off+local,strides=(stride,4))
    require(bool(np.isfinite(arr).all()),"nonfinite mesh position")
    lo=tuple(Q(float(x)) for x in arr.min(axis=0));hi=tuple(Q(float(x)) for x in arr.max(axis=0))
    return lo,hi,count


def mesh_bounds(d,buf,index,cache):
    meshes=d.get("meshes",[]);mesh=meshes[integer(index,0,len(meshes)-1,"mesh index")]
    require(not mesh.get("weights"),"morph mesh unsupported for static proxy")
    parts=[];count=0
    for p in mesh.get("primitives",[]):
        require(not p.get("targets") and "KHR_draco_mesh_compression" not in p.get("extensions",{}),"dynamic/compressed collider primitive")
        accessor=p.get("attributes",{}).get("POSITION")
        if accessor not in cache:cache[accessor]=position_bounds(d,buf,accessor)
        lo,hi,n=cache[accessor];parts.append((lo,hi));count+=n
    require(parts,"empty mesh")
    return tuple(min(a[0][i] for a in parts) for i in range(3)),tuple(max(a[1][i] for a in parts) for i in range(3)),count


def build(asset_raw,mapping_raw):
    mapping=load_json(mapping_raw)
    keys(mapping,["schema","source_repository","source_revision","asset_path","asset_sha256","scene_index","axis_map","units_per_meter","origin_fixed","collidable_nodes","ignored_nodes","destinations","link_policy","links"])
    require(mapping["schema"]=="warpfield.atlas-import.v1","mapping schema")
    require(isinstance(mapping["source_repository"],str) and re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+",mapping["source_repository"]),"source repository")
    require(isinstance(mapping["source_revision"],str) and HEX40.fullmatch(mapping["source_revision"]),"source revision")
    require(isinstance(mapping["asset_path"],str) and 0<len(mapping["asset_path"])<=1024 and not mapping["asset_path"].startswith("/") and ".." not in mapping["asset_path"].split("/"),"source asset path")
    asset_hash=hashlib.sha256(asset_raw).hexdigest();require(asset_hash==mapping["asset_sha256"],"source GLB SHA256 mismatch")
    d,buf=glb(asset_raw);nodes,world,dynamic=active_nodes(d,mapping["scene_index"])
    axis=mapping["axis_map"];require(isinstance(axis,list) and len(axis)==3 and all(type(x) is int for x in axis) and sorted(map(abs,axis))==[1,2,3],"axis_map must be signed permutation")
    units=mapping["units_per_meter"];keys(units,["numerator","denominator"])
    scale=Q(integer(units["numerator"],1,1_000_000,"unit numerator"),integer(units["denominator"],1,1_000_000,"unit denominator"))*1024
    origin=xyz(mapping["origin_fixed"])
    def fixed(p):return tuple(Q(origin[i])+(1 if axis[i]>0 else -1)*scale*p[abs(axis[i])-1] for i in range(3))
    active_mesh={i for i in world if "mesh" in nodes[i]}
    col=mapping["collidable_nodes"];require(isinstance(col,list) and len(col)<=MAX_BOXES,"collidable count")
    for i in col:integer(i,0,len(nodes)-1,"collidable node")
    require(len(set(col))==len(col),"duplicate collidable node")
    ignored={}
    for r in mapping["ignored_nodes"]:
        keys(r,["node","reason"]);i=integer(r["node"],0,len(nodes)-1,"ignored node")
        require(i not in ignored and isinstance(r["reason"],str) and 4<=len(r["reason"])<=512,"ignored node/reason")
        ignored[i]=r["reason"]
    require(not(set(col)&ignored.keys()) and set(col)|ignored.keys()==active_mesh,"every active mesh node must be classified exactly once")
    cache={};mesh_cache={};boxes=[];proxies=[]
    for i in sorted(col):
        require(not dynamic[i],f"collider node {i} has animated/skinned ancestor")
        node=nodes[i];mesh=node["mesh"]
        if mesh not in mesh_cache:mesh_cache[mesh]=mesh_bounds(d,buf,mesh,cache)
        lo,hi,count=mesh_cache[mesh]
        # Affine images of a box reach their extrema at corners. Rational
        # arithmetic preserves conservative extrema under the decoded glTF TRS.
        pts=[fixed(apply(world[i],p)) for p in itertools.product(*zip(lo,hi))]
        # One fixed unit padding absorbs minor renderer/import rounding. This
        # is NOT a guarantee for arbitrary renderer deformation or animations.
        mn=xyz([math.floor(min(p[j] for p in pts))-1 for j in range(3)])
        mx=xyz([math.ceil(max(p[j] for p in pts))+1 for j in range(3)])
        boxes.append((mn,mx));proxies.append({"node":i,"name":node.get("name",""),"min":list(mn),"max":list(mx),"sourceVertices":count})
    dest=[]
    require(isinstance(mapping["destinations"],list) and 1<=len(mapping["destinations"])<=MAX_POINTS,"destination count")
    for p in mapping["destinations"]:
        keys(p,["id","label"],["position_m","node","local_offset_m"])
        require(isinstance(p["id"],str) and ID.fullmatch(p["id"]),"destination id")
        label=p["label"];require(isinstance(label,str) and 1<=len(label.encode())<=256 and not any(ord(c)<32 or 127<=ord(c)<=159 for c in label),"destination label")
        if "position_m" in p:
            require("node" not in p and "local_offset_m" not in p,"ambiguous destination")
            pos=vector(p["position_m"],3)
        else:
            i=integer(p.get("node"),0,len(nodes)-1,"destination node")
            require(i in world and not dynamic[i],"destination node not active/static")
            pos=apply(world[i],vector(p.get("local_offset_m",[0,0,0]),3))
        coords=xyz([round(x) for x in fixed(pos)])
        dest.append({"id":p["id"],"label":label,"position":list(coords)})
    dest.sort(key=lambda p:p["id"]);ids={p["id"]:i for i,p in enumerate(dest)}
    require(len(ids)==len(dest) and len({tuple(p["position"]) for p in dest})==len(dest),"duplicate destination id/position")
    policy=mapping["link_policy"];require(policy in ("authored","visibility"),"link policy")
    links=[];require(isinstance(mapping["links"],list) and len(mapping["links"])<=MAX_LINKS,"link count")
    for e in mapping["links"]:
        require(isinstance(e,list) and len(e)==2 and all(isinstance(s,str) and s in ids for s in e) and e[0]!=e[1],"invalid link")
        links.append(tuple(sorted(ids[s] for s in e)))
    links.sort();require(len(set(links))==len(links),"duplicate link")
    if policy=="visibility":require(len(dest)<=256 and not links,"visibility graph bound")
    mapping_hash=hashlib.sha256(mapping_raw).hexdigest()
    pack=bytearray(struct.pack("<4sHH",b"WFA1",1,int(policy=="visibility")))
    pack.extend(bytes.fromhex(mapping["source_revision"]));pack.extend(bytes.fromhex(asset_hash));pack.extend(bytes.fromhex(mapping_hash))
    pack.extend(struct.pack("<III",len(dest),len(boxes),len(links)))
    for p in dest:
        for s in (p["id"],p["label"]):
            b=s.encode();pack.extend(struct.pack("<H",len(b)));pack.extend(b)
        pack.extend(struct.pack("<3q",*p["position"]))
    for mn,mx in boxes:pack.extend(struct.pack("<6q",*mn,*mx))
    for i,j in links:pack.extend(struct.pack("<II",i,j))
    require(len(pack)<=MAX_PACK,"pack exceeds byte budget")
    manifest={"schema":"warpfield.atlas-pack.v1","source":{"repository":mapping["source_repository"],"revision":mapping["source_revision"],"assetPath":mapping["asset_path"],"assetSha256":asset_hash,"mappingSha256":mapping_hash},"packSha256":hashlib.sha256(pack).hexdigest(),"packBytes":len(pack),"sceneIndex":mapping["scene_index"],"fixedUnitsPerWorldUnit":1024,"axisMap":axis,"unitsPerMeter":units,"originFixed":list(origin),"meshNodeCount":len(active_mesh),"classifiedMeshNodes":len(col)+len(ignored),"proxyCount":len(boxes),"ignoredNodes":[{"node":i,"reason":ignored[i]} for i in sorted(ignored)],"destinations":dest,"linkPolicy":policy,"links":[[dest[i]["id"],dest[j]["id"]] for i,j in links],"proxies":proxies,"qualification":"Static conservative proxies for declared colliders, not collision qualification of ignored nodes, animated geometry, renderer or actual flight. Source revision is caller-attested; raw asset and mapping bytes are hashed."}
    return bytes(pack),manifest


def read_bounded(path,cap):
    require(path.is_file() and path.stat().st_size<=cap,"input size/file")
    raw=path.read_bytes();require(len(raw)<=cap,"input grew beyond budget");return raw


def main():
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument("--glb",type=Path,required=True);ap.add_argument("--mapping",type=Path,required=True);ap.add_argument("--out",type=Path,required=True);a=ap.parse_args()
    raw=read_bounded(a.glb,MAX_GLB);m=read_bounded(a.mapping,32*1024**2);pack,manifest=build(raw,m)
    a.out.mkdir(parents=True,exist_ok=True)
    for name,value in (("world.wfa",pack),("manifest.json",(json.dumps(manifest,ensure_ascii=False,indent=2,sort_keys=True)+"\n").encode())):
        p=a.out/name;tmp=a.out/(name+".tmp")
        # No overwrite of an existing different artifact.
        if p.exists():require(p.read_bytes()==value,f"existing output differs: {p}");continue
        with tmp.open("xb") as f:f.write(value);f.flush();os.fsync(f.fileno())
        os.replace(tmp,p)
    print(json.dumps({k:manifest[k] for k in ("schema","source","packSha256","packBytes","meshNodeCount","proxyCount","classifiedMeshNodes")},ensure_ascii=False))

if __name__=="__main__":main()
