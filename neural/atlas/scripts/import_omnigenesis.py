#!/usr/bin/env python3
"""Bind a complete original OMNIGENESIS package to aerial observation routes.
Uses the recovered static GLB importer; no scene or geometry generation.
All non-library meshes are colliders, including terrain and water.
The conservative altitude is a derived observation plane, NOT a landing site.
"""
from pathlib import Path
import argparse,hashlib,itertools,json,math,struct,sys
from fractions import Fraction as Q
import import_living_atlas as imp

def sha(raw):return hashlib.sha256(raw).hexdigest()
def fail(cond,msg):
    if not cond:raise ValueError(msg)
def prepare(root,revision,out):
    fail(imp.HEX40.fullmatch(revision) is not None,"exact source revision")
    raw=(root/"world.json").read_bytes()
    world=imp.load_json(raw)
    fail(world["schema"]=="omnigenesis.world/1","manifest schema")
    files=world["package"]["files"]
    fail(set(("world.glb","world_hi.glb","grid.bin","program.json"))==set(files),"complete four-file canonical package required")
    h=hashlib.sha256()
    for name in ("world.glb","world_hi.glb","grid.bin","program.json"):
        row=files[name]
        fail(Path(name).name==name,"package path")
        p=root/name
        fail(p.is_file() and p.stat().st_size==row["bytes"],"file size "+name)
        with p.open("rb") as f:actual=hashlib.file_digest(f,"sha256").hexdigest()
        fail(actual==row["sha256"],"file hash "+name)
        h.update(name.encode());h.update(actual.encode())
    fail(h.hexdigest()==world["package"]["id"],"package identity mismatch")
    fail(files["program.json"]["sha256"]==world["id"],"program id")
    grid=(root/"grid.bin").read_bytes()
    magic,version,n,ox,oz,cell=struct.unpack_from("<4sIIfff",grid)
    fail(magic==b"OGGR" and version==1 and 0<n<=2048 and len(grid)==24+7*n*n and n==world["grid"]["n"],"OGGR grid")
    # Use the *same* unquantized high-detail GLB for proxy construction and
    # viewer. The original quantized runtime GLB remains unchanged in package.
    asset=(root/"world_hi.glb").read_bytes();doc,buf=imp.glb(asset)
    scene=doc.get("scene",0);nodes,trans,dynamic=imp.active_nodes(doc,scene)
    hidden=set()
    for i in trans:
        og=nodes[i].get("extras",{}).get("og",{})
        if og.get("hidden") is True and og.get("kind") in ("puppet_library","proto_library","lod_library"):
            stack=[i]
            while stack:
                j=stack.pop()
                if j in hidden:continue
                hidden.add(j);stack.extend(nodes[j].get("children",[]))
    col=[];ignored=[];cache={};meshes={};highest=None
    for i,m in trans.items():
        node=nodes[i]
        if "mesh" not in node:continue
        if i in hidden:
            ignored.append({"node":i,"reason":"Canonical hidden prototype/puppet/LOD library; not a placed static object."});continue
        fail(not dynamic[i],"animated placed mesh needs explicit dynamic qualification")
        mesh=node["mesh"]
        if mesh not in meshes:meshes[mesh]=imp.mesh_bounds(doc,buf,mesh,cache)
        lo,hi,_=meshes[mesh]
        top=max(imp.apply(m,p)[1] for p in itertools.product(*zip(lo,hi)))
        highest=top if highest is None else max(highest,top)
        col.append(i)
    fail(highest is not None and col,"no placed static geometry")
    elevation=math.ceil(highest)+8
    pois=world["pois"];fail(1<=len(pois)<=256,"POI count")
    home=next(p for p in pois if p["id"]=="well")
    origin=[round(-imp.number(home["pos"][0])*1024),-elevation*1024,round(-imp.number(home["pos"][2])*1024)]
    dest=[];source_pois=[]
    for p in pois:
        ident=p["id"].lower().replace("_","-")
        x,y,z=map(float,p["pos"])
        dest.append({"id":ident,"label":p["id"],"position_m":[x,elevation,z]})
        source_pois.append({"id":ident,"sourceId":p["id"],"kind":p["kind"],"authoredPosition":[x,y,z],"observationPosition":[x,elevation,z]})
    # The canonical package has uniquely authored POIs; reject any collision
    # after normalization or fixed-point projection rather than merging IDs.
    mapping={"schema":"warpfield.atlas-import.v1","source_repository":"SalesSquad/savi","source_revision":revision,"asset_path":"omnigenesis/generated/world_hi.glb","asset_sha256":sha(asset),"scene_index":scene,"axis_map":[1,2,3],"units_per_meter":{"numerator":1,"denominator":1},"origin_fixed":origin,"collidable_nodes":col,"ignored_nodes":ignored,"destinations":dest,"link_policy":"visibility","links":[]}
    mapping_raw=(json.dumps(mapping,sort_keys=True,ensure_ascii=False,separators=(",",":"))+"\n").encode()
    pack,manifest=imp.build(asset,mapping_raw)
    out.mkdir(parents=True,exist_ok=True)
    evidence={"schema":"warpfield.omnigenesis-observation.v1","sourceRevision":revision,"worldManifestSha256":sha(raw),"packageId":world["package"]["id"],"programId":world["id"],"geometrySha256":sha(asset),"gridSha256":sha(grid),"gridCells":n*n,"originalWorldName":world["name"],"authoredPOIs":source_pois,"staticMeshNodes":len(col),"hiddenLibraryMeshNodes":len(ignored),"observationalAltitudeMeters":elevation,"originFixed":origin,"packSha256":sha(pack),"packBytes":len(pack),"qualification":"Original compiled high-detail static geometry, conservative aerial observation plane; no landing, dynamic inhabitants, physics contact or full browser activation claim."}
    for path,b in [("world.wfa",pack),("mapping.json",mapping_raw),("manifest.json",(json.dumps(manifest,indent=2,ensure_ascii=False)+"\n").encode()),("source-receipt.json",(json.dumps(evidence,indent=2,ensure_ascii=False)+"\n").encode())]:
        p=out/path
        if p.exists():fail(p.read_bytes()==b,"conflicting output "+path)
        else:p.write_bytes(b)
    print(json.dumps({k:v for k,v in evidence.items() if k!="authoredPOIs"},indent=2))
if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("--package",type=Path,required=True);p.add_argument("--source-revision",required=True);p.add_argument("--out",type=Path,required=True);a=p.parse_args();prepare(a.package,a.source_revision,a.out)
