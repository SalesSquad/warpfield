import copy,hashlib,json,struct,unittest
from pathlib import Path
from import_living_atlas import build,glb,MAX_GLB
ROOT=Path(__file__).resolve().parents[1]
RAW=(ROOT/'fixtures/synthetic-obstacle.glb').read_bytes()
MAP=json.loads((ROOT/'fixtures/synthetic-mapping.json').read_text())

def encode(d,buf):
    j=json.dumps(d,separators=(',',':'),sort_keys=True,default=float).encode();j+=b' '*((-len(j))%4);buf+=b'\0'*((-len(buf))%4)
    body=struct.pack('<II',len(j),0x4e4f534a)+j+struct.pack('<II',len(buf),0x004e4942)+buf
    return struct.pack('<4sII',b'glTF',2,len(body)+12)+body

def changed(fn):
    d,buf=glb(RAW);fn(d);return encode(d,bytes(buf))

def run(raw=RAW,m=None):
    m=copy.deepcopy(MAP if m is None else m);m['asset_sha256']=hashlib.sha256(raw).hexdigest()
    return build(raw,json.dumps(m,sort_keys=True).encode())

class ImportTests(unittest.TestCase):
    def test_decoded_geometry_and_nested_transform(self):
        p,m=run();self.assertEqual(m['proxyCount'],2)
        self.assertEqual(m['proxies'][0]['min'],[-1025,-5121,-5121]);self.assertEqual(m['proxies'][0]['max'],[1025,5121,5121])
        self.assertEqual(m['proxies'][1]['min'],[22*1024-1,-1,-2*1024-1]);self.assertEqual(m['proxies'][1]['max'],[24*1024+1,4*1024+1,1])
        self.assertEqual(run()[0],p)
    def test_real_vertices_not_declared_bounds(self):
        raw=changed(lambda d:d['accessors'][0].update(min=[0,0,0],max=[0,0,0]));self.assertEqual(run(raw)[1]['proxies'],run()[1]['proxies'])
    def test_all_nodes_classified(self):
        m=copy.deepcopy(MAP);m['collidable_nodes']=[0]
        with self.assertRaisesRegex(ValueError,'classified'):run(m=m)
        m['ignored_nodes']=[{'node':2,'reason':'Noncollidable decoration (fixture only)'}];self.assertEqual(run(m=m)[1]['proxyCount'],1)
    def test_reject_animated_and_instanced_colliders(self):
        raw=changed(lambda d:d.update(animations=[{'channels':[{'target':{'node':1,'path':'translation'}}]}]))
        with self.assertRaisesRegex(ValueError,'animated/skinned'):run(raw)
        raw=changed(lambda d:d['nodes'][0].update(extensions={'EXT_mesh_gpu_instancing':{'attributes':{}}}))
        with self.assertRaisesRegex(ValueError,'animated/skinned'):run(raw)
    def test_hash_and_truncation(self):
        with self.assertRaisesRegex(ValueError,'SHA256'):build(RAW+b'bad',json.dumps(MAP).encode())
        with self.assertRaises(ValueError):run(RAW[:-4])
    def test_external_and_sparse(self):
        raw=changed(lambda d:d['buffers'][0].update(uri='unavailable.bin'))
        with self.assertRaisesRegex(ValueError,'external'):run(raw)
        raw=changed(lambda d:d['accessors'][0].update(sparse={}))
        with self.assertRaisesRegex(ValueError,'POSITION'):run(raw)
    def test_axis_mapping(self):
        m=copy.deepcopy(MAP);m['axis_map']=[-3,2,1];m['origin_fixed']=[100,200,300];m['units_per_meter']={'numerator':2,'denominator':1}
        manifest=run(m=m)[1];start=next(x for x in manifest['destinations'] if x['id']=='start')
        self.assertEqual(start['position'],[100,200,300-16*1024])
    def test_cycle_and_bad_index(self):
        raw=changed(lambda d:d['nodes'][2].update(children=[1]))
        with self.assertRaisesRegex(ValueError,'cycle'):run(raw)
        raw=changed(lambda d:d['accessors'][0].update(count=1000000))
        with self.assertRaisesRegex(ValueError,'range'):run(raw)
    def test_unknown_mapping_and_duplicate_links(self):
        m=copy.deepcopy(MAP);m['invented']='unknown'
        with self.assertRaisesRegex(ValueError,'mapping field'):run(m=m)
        m=copy.deepcopy(MAP);m['links'].append(['goal','start'])
        with self.assertRaisesRegex(ValueError,'duplicate link'):run(m=m)

if __name__=='__main__':unittest.main()
