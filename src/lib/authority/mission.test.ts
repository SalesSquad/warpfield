import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { FlightAuthority } from "./runtime.ts";
import { MissionController } from "./mission.ts";
import { decodeLegs } from "./preview-types.ts";
const bytes = readFileSync(new URL("./warp_core.wasm", import.meta.url));
async function setup() {
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const authority = new FlightAuthority(instance);
  return { authority, mission: new MissionController(authority) };
}
const controls = {
  kind: "controls" as const,
  legs: decodeLegs([260, 262, 267, 269, 272, 274, 276], "nav"),
};
test("preview is nonmutating and confirmed exact plan produces the fork digest", async () => {
  const { authority, mission } = await setup();
  mission.pause(true);
  const start = authority.pose();
  const p = mission.preview(controls);
  assert.deepEqual(authority.pose(), start);
  assert.ok(p.points.length > 1);
  assert.equal(p.ticks, 60);
  if (p.spec.kind === "controls") p.spec.legs[0].yaw = 4096;
  const done = mission.commit(p.id);
  for (let i = 0; i < 60; i++) assert.ok(mission.advance());
  const r = await done;
  assert.equal(r.status, "completed");
  assert.equal(r.actualDigest, p.endDigest);
  assert.equal(mission.advance(), null);
});
test("stale approval and manual interruption cannot claim completion", async () => {
  const { authority, mission } = await setup();
  mission.pause(true);
  const p = mission.preview(controls);
  authority.stepRaw(controls.legs[0]);
  assert.throws(() => mission.commit(p.id), /stale/);
  const q = mission.preview(controls);
  const done = mission.commit(q.id);
  mission.advance();
  mission.interrupt("Pilot input");
  assert.equal((await done).status, "interrupted");
  assert.equal((await done).ticks, 1);
});
test("exact goal preview and replay match full ECS digest", async () => {
  const { authority, mission } = await setup();
  mission.pause(true);
  const before = authority.pose();
  const p = mission.preview({ kind: "goal", target: [123456, 32456, -40000] });
  assert.deepEqual(authority.pose(), before);
  assert.ok(p.goal && p.ticks >= p.goal.lowerBound);
  const done = mission.commit(p.id);
  for (let i = 0; i < p.ticks; i++) assert.ok(mission.advance());
  assert.equal((await done).status, "completed");
  assert.throws(() => decodeLegs([261, 263, 266, 269, 272, 274, 276], "nav"), /clarification/);
});
