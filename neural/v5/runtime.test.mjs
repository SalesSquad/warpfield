import assert from "node:assert/strict";
import {test} from "node:test";
import {parse,features,Planner} from "./runtime.mjs";
test("typed framing validates state and chunk bounds",()=>{
 const r=parse("MISSION fi state=0,2,1,1,1,2 ensin nouse, alas; sitten käänny — oikealle");
 assert.equal(r.kind,"mission");assert.equal(r.state.length,22);assert.equal(r.chunks.length,4);assert.equal(r.meta[2][4],1);
 assert.throws(()=>parse("NAV en state=3,0,0,0,0,0 turn left"));assert.throws(()=>parse("NAV en state=0,0,0,0,0,0 "+Array(18).fill("go").join(",")));
 assert.deepEqual(parse("LOKI: Frost Gate, Amber Reach"),{kind:"log",count:2});
});
test("Unicode signed hash features deterministic and bounded",()=>{
 const a=features("Käänny vänster, nouse"),b=features("Käänny vänster, nouse");assert.deepEqual(a,b);assert.equal(a.length,1024);assert.ok(Math.abs(a.reduce((s,v)=>s+v*v,0)-1)<1e-6);
 assert.throws(()=>new Planner({schema:"warpfield.v5.own-planner.v1"}));
});
