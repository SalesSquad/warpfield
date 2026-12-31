#!/usr/bin/env python3
"""Qualification only. Two ephemeral loopback handlers; no actual service or data."""
import hashlib
import http.client
import json
from pathlib import Path
import subprocess
import sys
import threading
from http.server import HTTPServer
ROOT = Path(__file__).resolve().parents[1]
def main():
    raw = (ROOT / "warp_service.py").read_bytes()
    assert hashlib.sha1(f"blob {len(raw)}\0".encode()+raw).hexdigest()=="864f04ba03a15a7038585f2c6ea1c0690c5cb2a9"
    marker=b'HTTPServer(("127.0.0.1", 18795), H).serve_forever()'
    assert raw.count(marker)==1 and raw.rstrip().endswith(marker)
    # Exact incumbent H/compile_schedule, only do not run the fixed-port startup.
    src=raw.removesuffix(b"\n").removesuffix(marker)
    baseline={}; native={}
    exec(compile(src,"warp_service.py","exec"),baseline)
    exec(compile(src,"warp_service.py","exec"),native)
    child=subprocess.Popen([sys.argv[1]],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding="utf-8",bufsize=1)
    calls=0
    def native_compile(h,q,m):
        nonlocal calls
        assert all(type(v) is int and 0<=v<=0xffffffff for v in (h,q,m))
        calls+=1
        child.stdin.write(f"synthetic-v1 {h} {q} {m}\n");child.stdin.flush()
        result=json.loads(child.stdout.readline())
        return (None,result["error"]) if "error" in result else (result,None)
    native["compile_schedule"]=native_compile
    servers=[HTTPServer(("127.0.0.1",0),ns["H"]) for ns in (baseline,native)]
    ts=[threading.Thread(target=s.serve_forever,daemon=True) for s in servers]
    for t in ts:t.start()
    def request(s,method,path,body=None):
        with_http=http.client.HTTPConnection("127.0.0.1",s.server_port,timeout=2)
        try:
            with_http.request(method,path,body,{"Content-Type":"application/json"})
            r=with_http.getresponse()
            return r.status,r.getheader("Content-Type"),r.read()
        finally:with_http.close()
    digest=hashlib.sha256(); semantic=byte_equal=0;statuses={}
    def pair(method,path,body=None):
        nonlocal semantic,byte_equal
        a,b=[request(s,method,path,body) for s in servers]
        assert a[:2]==b[:2] and json.loads(a[2])==json.loads(b[2]),(method,path,body,a,b)
        semantic+=1;byte_equal+=int(a==b);statuses[a[0]]=statuses.get(a[0],0)+1
        digest.update((str(a[0])+"\n").encode()+a[2]+b"\n")
        return a
    try:
        # Fixed 512 distinct resource scenarios, each with varied immutable input,
        # additional harmless request metadata included in original request hash.
        for j in range(512):
            steps=1+(j%16);q=[1,7,120][(j//16)%3]
            m=1+((j*37+11)%((1<<steps)-1))
            data={"synthetic":True,"horizon":steps*q,"quantum":q,"mask":m,"sample":j}
            before=calls
            a=pair("POST","/api/survey_schedule",json.dumps(data).encode())
            assert calls==before+1
            resp=json.loads(a[2]); assert resp["input_sha256"]==hashlib.sha256(json.dumps(data,sort_keys=True).encode()).hexdigest()
        for h,q,m in [(0,7,1),(481,120,1),(1921,120,1),(112,0,1),(112,7,0),(112,7,1<<16),(112,7,511),(1,121,1)]:
            data={"synthetic":True,"horizon":h,"quantum":q,"mask":m};a=pair("POST","/api/survey_schedule",json.dumps(data).encode());assert a[0]==422
        before=calls
        for data in [{},{"synthetic":False,"horizon":112,"quantum":7,"mask":15},{"synthetic":True,"horizon":112,"quantum":7},{"synthetic":True,"horizon":"not-a-number","quantum":7,"mask":15}]:
            assert pair("POST","/api/survey_schedule",json.dumps(data).encode())[0]==400
        assert pair("POST","/api/survey_schedule",b"{")[0]==400
        assert pair("GET","/health")[0]==200
        assert pair("GET","/missing")[0]==404
        assert pair("POST","/missing",b"{}")[0]==404
        assert calls==before==520
        assert semantic==528 and byte_equal==528
        child.stdin.close();assert child.wait(timeout=5)==0
        print(f"HTTP synthetic-only records={semantic} byte_equal={byte_equal} compiler_calls={calls} statuses={statuses} transcript_sha256={digest.hexdigest()}")
    finally:
        for s in servers:s.shutdown();s.server_close()
        for t in ts:t.join(timeout=5)
        if child.poll() is None:child.kill();child.wait()
if __name__=="__main__":main()
