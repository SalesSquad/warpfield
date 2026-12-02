import assert from "node:assert/strict";
import {test} from "node:test";
import {VARIANTS,goalFeatures,goalControl,GoalSelector} from "./goal_runtime.mjs";
const s={p:[0,0,0],v:[0,0,0],h:0,pitch:0},target=[0,0,-100000];
test("goal state, bounded controls and finite features",()=>{
 assert.equal(VARIANTS.length,13);assert.equal(goalFeatures(s,target).length,12);
 for(let i=0;i<VARIANTS.length;i++){const a=goalControl(i,s,target);assert.equal(a.length,3);assert.ok(a.every(Number.isFinite));assert.ok(Math.abs(a[0])<=1&&Math.abs(a[1])<=1&&a[2]>=0&&a[2]<=1);assert.deepEqual(goalControl(i,s,[0,0,0]),[0,0,0])}
 assert.throws(()=>goalControl(13,s,target));assert.throws(()=>goalFeatures(s,[0,Infinity,0]));assert.throws(()=>new GoalSelector({schema:"warpfield.v5.spatial.selector.v1"}));
});
