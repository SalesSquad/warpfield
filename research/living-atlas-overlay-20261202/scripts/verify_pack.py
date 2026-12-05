#!/usr/bin/env python3
"""Independent byte-level reconstruction of a WFA1 pack from source GLB and mapping.
The expected pack digest must come from the trusted owner/source receipt, not the pack.
"""
import argparse,hashlib,json
from pathlib import Path
from import_living_atlas import build,read_bounded,MAX_GLB,MAX_PACK,require

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--glb',type=Path,required=True);p.add_argument('--mapping',type=Path,required=True);p.add_argument('--pack',type=Path,required=True);p.add_argument('--expected-pack-sha256',required=True)
    a=p.parse_args();raw=read_bounded(a.pack,MAX_PACK)
    h=hashlib.sha256(raw).hexdigest();require(h==a.expected_pack_sha256,'pack digest differs from trusted pin')
    expected,m=build(read_bounded(a.glb,MAX_GLB),read_bounded(a.mapping,32*1024**2))
    require(raw==expected,'pack is not byte-identical to source reconstruction')
    print(json.dumps({'schema':'warpfield.atlas-pack-reconstruction.v1','packSha256':h,'bytes':len(raw),'source':m['source'],'byteIdentical':True,'qualification':'Reconstruction from supplied source bytes; repository provenance must be independently established.'}))
if __name__=='__main__':main()
