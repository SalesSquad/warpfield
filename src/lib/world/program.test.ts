import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { FlightAuthority } from "../authority/runtime.ts";
import { MissionController } from "../authority/mission.ts";
import { parseProgram, formatProgram, validScene, DEFAULT_PROGRAM } from "./program.ts";
const bytes = readFileSync(new URL("../authority/warp_core.wasm", import.meta.url));
async function setup() {
  const { instance } = await WebAssembly.instantiate(bytes, {});
  return new FlightAuthority(instance);
}
const scene = {
  schema: "warpfield.scene.v1" as const,
  seed: 0,
  origin: [0, 0, 0] as [number, number, number],
};
test("typed operations roundtrip, reject unknowns and late clearance changes", () => {
  const ops = parseProgram(
    "AVOID 3\nOPTIMIZE effort\nNAVIGATE ember\nMAINTAIN -5 1\nWAIT 2\nTRANSIT frost\nRETURN",
  );
  assert.deepEqual(parseProgram(formatProgram(ops)), ops);
  assert.throws(() => parseProgram("NAVIGATE aurora\nAVOID 3"));
  assert.throws(() => parseProgram("RETURN home"));
  assert.equal(validScene(scene), true);
  assert.equal(validScene({ ...scene, seed: -1 }), false);
});
test("verified world mission detours, waits, returns and restores snapshot", async () => {
  const a = await setup();
  a.installScene(scene);
  const m = new MissionController(a);
  m.pause(true);
  const before = a.pose();
  const p = m.preview({ kind: "program", scene, ops: parseProgram(DEFAULT_PROGRAM) });
  assert.deepEqual(a.pose(), before);
  assert.ok(p.program && p.program.detours > 0 && p.program.compiledTicks > 0);
  assert.deepEqual(p.program?.visits, [1, 0]);
  const result = m.commit(p.id);
  for (let i = 0; i < p.ticks; i++) assert.ok(m.advance());
  const r = await result;
  assert.equal(r.status, "completed");
  assert.equal(r.actualDigest, p.endDigest);
  const snap = a.saveSnapshot();
  assert.ok(snap);
  const b = await setup();
  assert.ok(b.restoreSnapshot(snap));
  assert.deepEqual(b.pose(), a.pose());
  assert.deepEqual(b.scene(), a.scene());
  const corrupt = { ...snap, digest: "0000000000000000" };
  assert.equal(b.restoreSnapshot(corrupt), false);
  assert.equal(b.scene(), null);
});
test("scene replacement invalidates pending program and moving hazards advance with time", async () => {
  const a = await setup();
  a.installScene(scene);
  const m = new MissionController(a);
  m.pause(true);
  const p = m.preview({ kind: "program", scene, ops: parseProgram("WAIT 1") });
  const old = a.scene()!.objects[8].position;
  a.installScene({ ...scene, seed: 1 });
  assert.throws(() => m.commit(p.id), /stale|rejected/);
  a.installScene(scene);
  const q = m.preview({ kind: "program", scene, ops: parseProgram("WAIT 1") });
  const done = m.commit(q.id);
  for (let i = 0; i < q.ticks; i++) m.advance();
  assert.equal((await done).status, "completed");
  assert.notDeepEqual(a.scene()!.objects[8].position, old);
});
