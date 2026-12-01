import {test} from "node:test";
import assert from "node:assert/strict";
import {buildChartExport} from "../src/components/warp/chart.ts";

test("serialized chart is copied independently and keeps the recorded coordinates and log", () => {
  const samples=[{x:1,y:2,mood:"ice"},{x:3,y:4,mood:"amber"},{x:Infinity,y:8,mood:"violet"}];
  const places=[{id:"internal",sector:"Sector 7",line:"A quiet sector.",mood:"ice",x:1,y:2}];
  const out=buildChartExport(samples,places,"A short log.");
  assert.deepEqual(out,{
    schema:"warpfield.flight-chart/v1",
    samples:[{x:1,y:2,mood:"ice"},{x:3,y:4,mood:"amber"}],
    places:[{sector:"Sector 7",line:"A quiet sector.",mood:"ice",x:1,y:2}],
    entry:"A short log.",
  });
  out.samples[0].x=0;
  assert.equal(samples[0].x,1);
});
