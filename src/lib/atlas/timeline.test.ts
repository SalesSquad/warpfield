import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { AtlasFlight } from "./authority.ts";
import { ResidentTimeline, remainingVisits, type Sim } from "./timeline.ts";
import { ResidentProjection } from "./projection.ts";
import { atlasPin } from "./pin.ts";
import { residentPin } from "./resident-pin.ts";
import { createWasmSim } from "../../../vendor/omnigenesis/runtime/sim/wasm.js";
import type { AtlasWorld, Destination, Vec3 } from "./assets.ts";
const root = new URL("../../../", import.meta.url);
const bytes = (p: string) => Uint8Array.from(readFileSync(new URL(p, root))).buffer;
const sha = (b: ArrayBuffer) => createHash("sha256").update(new Uint8Array(b)).digest("hex");
async function setup() {
  const dir = "public/living-atlas/";
  const worldText = new TextDecoder().decode(bytes(dir + "world.json"));
  const world = JSON.parse(worldText) as AtlasWorld;
  const residentBytes = bytes(dir + "og_sim.wasm"),
    flightBytes = bytes("src/lib/authority/warp_core.wasm"),
    pack = bytes(dir + "world.wfa"),
    gridBytes = bytes(dir + "grid.bin");
  assert.equal(sha(residentBytes), residentPin!.sha256);
  assert.equal(sha(flightBytes), atlasPin.flightSha256);
  assert.equal(sha(pack), atlasPin.packSha256);
  assert.equal(sha(gridBytes), atlasPin.gridSha256);
  const destinations = atlasPin.destinations.map((d) => ({
    ...d,
    position: d.position as Vec3,
    poi: world.pois.find((p) => p.id.toLowerCase().replaceAll("_", "-") === d.id)!,
  })) as Destination[];
  const sim = await createWasmSim(
    { world, worldText, gridBytes },
    { verifiedBytes: residentBytes, seed: world.seed },
  );
  const flight = await AtlasFlight.create({ flightBytes, pack, destinations });
  return {
    sim,
    flight,
    timeline: new ResidentTimeline(sim, destinations),
    destinations,
  };
}
const visits = [
  { id: "barn", dwell: 3 },
  { id: "berries-1", dwell: 3 },
  { id: "berries-2", dwell: 3 },
];
async function drive(batch: number, cut?: number) {
  const a = await setup();
  a.timeline.idle(15);
  const plan = a.flight.preview(visits);
  a.timeline.startFlight(plan);
  a.flight.approve(plan.id);
  let receipt = null;
  while (a.flight.running) {
    const before = a.flight.pose().tick;
    const n = cut === undefined ? batch : Math.min(batch, cut - (before - 1));
    if (n <= 0) {
      receipt = a.flight.cancel();
      break;
    }
    receipt = a.flight.advance(n);
    a.timeline.flightTicks(a.flight.pose().tick - before);
  }
  assert.ok(receipt);
  a.timeline.endFlight(receipt);
  a.flight.annotateResident(receipt, a.timeline.tick, a.timeline.hash);
  return { ...a, receipt, plan };
}
test("joint source runtimes deterministic across flight batches and exact replay", async () => {
  const a = await drive(7),
    b = await drive(120);
  assert.equal(a.receipt.actualEnd, "36f3596972efa2d6");
  assert.equal(a.timeline.tick, 15 + Math.floor(415 / 2));
  assert.deepEqual(a.flight.history(), b.flight.history());
  assert.deepEqual(a.timeline.serialize(), b.timeline.serialize());
  const restored = await setup();
  restored.flight.restore(a.flight.serialize());
  restored.timeline.restore(a.timeline.serialize(), restored.flight.history());
  assert.deepEqual(restored.flight.pose(), a.flight.pose());
  assert.equal(restored.timeline.hash, a.timeline.hash);
  const bad = structuredClone(a.timeline.serialize());
  const event = bad.events[1];
  assert.ok(event.kind === "flight-end");
  event.residentHash = "0000000000000000";
  const fresh = await setup();
  fresh.flight.restore(a.flight.serialize());
  assert.throws(() => fresh.timeline.restore(bad, fresh.flight.history()), /mismatch/);
});
test("interrupted prefix remains durable; resume never repeats completed visits", async () => {
  const a = await drive(17, 180);
  assert.equal(a.receipt.status, "interrupted");
  const remaining = remainingVisits(a.receipt);
  assert.ok(a.receipt.completedVisits.length > 0 && remaining.length > 0);
  assert.deepEqual(remaining, visits.slice(a.receipt.completedVisits.length));
  const restored = await setup();
  restored.flight.restore(a.flight.serialize());
  restored.timeline.restore(a.timeline.serialize(), restored.flight.history());
  const p = restored.flight.preview(remaining);
  restored.timeline.startFlight(p);
  restored.flight.approve(p.id);
  let r = null;
  while (restored.flight.running) {
    const before = restored.flight.pose().tick;
    r = restored.flight.advance(120);
    restored.timeline.flightTicks(restored.flight.pose().tick - before);
  }
  assert.ok(r);
  restored.timeline.endFlight(r);
  restored.flight.annotateResident(r, restored.timeline.tick, restored.timeline.hash);
  assert.deepEqual(
    [...a.receipt.completedVisits, ...r.completedVisits],
    visits.map((v) => v.id),
  );
  const fresh = await setup();
  fresh.flight.restore(restored.flight.serialize());
  fresh.timeline.restore(restored.timeline.serialize(), fresh.flight.history());
  assert.equal(fresh.timeline.hash, restored.timeline.hash);
});
test("real resident call: arrival event and proximity, deterministic reconstruction", async () => {
  const a = await setup();
  const actor = a.sim.snapshot().agents.find((a) => a.kind === "villager")!;
  // Use actual nearest authored point from current snapshot, not invented coordinates.
  const candidates = [...a.destinations].sort(
    (x, y) =>
      Math.hypot(x.poi.pos[0] - actor.pos[0], x.poi.pos[2] - actor.pos[2]) -
      Math.hypot(y.poi.pos[0] - actor.pos[0], y.poi.pos[2] - actor.pos[2]),
  );
  const dest = candidates.find(
    (p) => Math.hypot(p.poi.pos[0] - actor.pos[0], p.poi.pos[2] - actor.pos[2]) > 4,
  )!;
  const t = a.timeline.call(actor.id, dest.id);
  assert.equal(t.status, "traveling");
  assert.throws(() => a.timeline.call(actor.id, dest.id), /active assignment/);
  for (let i = 0; i < 20 && a.timeline.history()[0].status === "traveling"; i++)
    a.timeline.idle(120);
  const h = a.timeline.history()[0];
  assert.equal(h.status, "arrived");
  assert.ok(
    h.observed &&
      Math.hypot(h.observed.position[0] - actor.pos[0], h.observed.position[2] - actor.pos[2]) > 3,
  );
  const fresh = await setup();
  fresh.timeline.restore(a.timeline.serialize(), []);
  assert.deepEqual(fresh.timeline.history(), a.timeline.history());
  assert.equal(fresh.timeline.hash, a.timeline.hash);
  console.log("RESIDENT_RESULT", JSON.stringify(h));
});

test("joint expedition dispatches real ground checks and independently restores outcomes", async () => {
  const a = await drive(31);
  const assigned = a.timeline.dispatchSurvey(a.receipt);
  assert.equal(assigned.length, 3);
  assert.equal(new Set(assigned.map((x) => x.task.agent)).size, 3);
  assert.deepEqual(new Set(assigned.map((x) => x.task.poiId)), new Set(visits.map((v) => v.id)));
  for (let i = 0; i < 20 && a.timeline.history().some((t) => t.status === "traveling"); i++)
    a.timeline.idle(120);
  const h = a.timeline.history();
  assert.ok(h.every((t) => t.status !== "traveling"));
  assert.ok(h.some((t) => t.status === "arrived"));
  const fresh = await setup();
  fresh.flight.restore(a.flight.serialize());
  fresh.timeline.restore(a.timeline.serialize(), fresh.flight.history());
  assert.deepEqual(fresh.timeline.history(), h);
  assert.equal(fresh.timeline.hash, a.timeline.hash);
  assert.throws(() => a.timeline.dispatchSurvey(a.receipt), /No unchecked/);
  const bad = structuredClone(a.timeline.serialize());
  const call = bad.events.find((e) => e.kind === "call")!;
  assert.ok(call.kind === "call" && call.survey);
  call.survey.flightDigest = "0000000000000000";
  const reject = await setup();
  reject.flight.restore(a.flight.serialize());
  assert.throws(() => reject.timeline.restore(bad, reject.flight.history()), /unverified survey/);
  console.log(
    "GROUND_EXPEDITION",
    JSON.stringify({
      assigned,
      h,
      residentHash: a.timeline.hash,
      flightHash: a.receipt.actualEnd,
      tick: a.timeline.tick,
    }),
  );
});

test("corrupt resident identity rejects the whole virtual survey before commands; clean retry uses actual WASM", async () => {
  const a = await setup();
  let corrupt = false,
    commands = 0;
  const target = a.destinations.find((d) => d.id === "berries-2")!;
  const shim: Sim = {
    tick: (n) => a.sim.tick(n),
    tickCount: () => a.sim.tickCount(),
    hash: () => a.sim.hash(),
    snapshot: () => {
      const s = a.sim.snapshot();
      return corrupt
        ? {
            ...s,
            agents: [
              ...s.agents,
              {
                id: 1_000_001,
                kind: "villager",
                name: "invalid fixture",
                pos: [...target.poi.pos],
              },
            ],
          }
        : s;
    },
    save: () => a.sim.save(),
    restore: (bytes) => a.sim.restore(bytes),
    command: (obj) => {
      commands++;
      return a.sim.command(obj);
    },
  };
  const timeline = new ResidentTimeline(shim, a.destinations);
  timeline.idle(15);
  const plan = a.flight.preview(visits);
  timeline.startFlight(plan);
  a.flight.approve(plan.id);
  let receipt = null;
  while (a.flight.running) {
    const before = a.flight.pose().tick;
    receipt = a.flight.advance(120);
    timeline.flightTicks(a.flight.pose().tick - before);
  }
  assert.ok(receipt);
  timeline.endFlight(receipt);
  a.flight.annotateResident(receipt, timeline.tick, timeline.hash);
  const before = timeline.serialize();
  corrupt = true;
  let error: unknown;
  try {
    timeline.dispatchSurvey(receipt);
  } catch (e) {
    error = e;
  }
  assert.equal(commands, 0, "invalid candidate must be rejected before any resident command");
  assert.match(String(error), /Invalid bounded assignment/);
  assert.deepEqual(timeline.serialize(), before);
  assert.deepEqual(timeline.history(), []);
  corrupt = false;
  const accepted = timeline.dispatchSurvey(receipt);
  assert.equal(accepted.length, 3);
  assert.equal(commands, 3);
  assert.equal(new Set(accepted.map((v) => v.task.agent)).size, 3);
});

test("rejected second native ground command rolls back state, journal and task list", async () => {
  const a = await drive(31);
  // Replay the actual resident authority into a wrapper that injects one rejection.
  const b = await setup();
  b.flight.restore(a.flight.serialize());
  let commands = 0;
  let reject = true;
  const shim: Sim = {
    tick: (n) => b.sim.tick(n),
    tickCount: () => b.sim.tickCount(),
    hash: () => b.sim.hash(),
    snapshot: () => b.sim.snapshot(),
    save: () => b.sim.save(),
    restore: (bytes) => b.sim.restore(bytes),
    command: (obj) => {
      commands++;
      // Simulate even a mutating failure from the underlying command path.
      const result = b.sim.command(obj);
      return reject && commands === 2 ? { ok: false, code: -1 } : result;
    },
  };
  const timeline = new ResidentTimeline(shim, b.destinations);
  timeline.restore(a.timeline.serialize(), b.flight.history());
  const before = timeline.serialize();
  assert.throws(() => timeline.dispatchSurvey(a.receipt), /Resident call rejected/);
  assert.equal(commands, 2);
  assert.deepEqual(timeline.serialize(), before);
  assert.deepEqual(timeline.history(), []);
  reject = false;
  const accepted = timeline.dispatchSurvey(a.receipt);
  assert.equal(accepted.length, 3);
  assert.equal(commands, 5);
  const control = a.timeline.dispatchSurvey(a.receipt);
  assert.deepEqual(accepted, control);
  assert.deepEqual(timeline.serialize(), a.timeline.serialize());
});

test("resident flight tick budget rejects overrun before any authority mutation", async () => {
  const a = await setup();
  const p = a.flight.preview(visits);
  assert.throws(() => a.timeline.startFlight({ ...p, id: "invalid" }), /budget/);
  a.timeline.startFlight(p);
  for (let remain = p.ticks; remain > 0;) {
    const n = Math.min(120, remain);
    a.timeline.flightTicks(n);
    remain -= n;
  }
  const tick = a.timeline.tick,
    hash = a.timeline.hash;
  assert.throws(() => a.timeline.flightTicks(1), /invalid accepted tick count/);
  assert.equal(a.timeline.tick, tick);
  assert.equal(a.timeline.hash, hash);
});

test("real resident presentation skips unchanged snapshots without changing the world", async () => {
  const a = await setup(),
    b = await setup();
  let snapshots = 0,
    changed = 0;
  const projection = new ResidentProjection({
    tickCount: () => a.sim.tickCount(),
    snapshot: () => {
      snapshots++;
      return a.sim.snapshot();
    },
  });
  assert.equal(projection.read().changed, true);
  for (let frame = 1; frame <= 480; frame++) {
    if (frame % 4 === 0) {
      a.sim.tick(1);
      b.sim.tick(1);
    }
    const p = projection.read();
    changed += Number(p.changed);
    assert.deepEqual(p.snapshot, b.sim.snapshot());
  }
  assert.equal(snapshots, 121);
  assert.equal(changed, 120);
  assert.equal(a.sim.hash(), b.sim.hash());
  const actor = a.sim.snapshot().agents.find((v) => v.kind === "villager")!;
  const dest = a.destinations[0];
  const cmd = {
    cmd: "call",
    agent: actor.id,
    x: dest.poi.pos[0],
    z: dest.poi.pos[2],
  };
  projection.invalidate();
  assert.ok(a.sim.command(cmd).ok);
  assert.ok(b.sim.command(cmd).ok);
  const updated = projection.read();
  assert.equal(updated.changed, true);
  assert.deepEqual(updated.snapshot, b.sim.snapshot());
  assert.equal(projection.read().changed, false);
  assert.equal(a.sim.hash(), b.sim.hash());
});

test("a rejected mutating single resident command is atomic and retryable", async () => {
  const a = await setup(),
    control = await setup();
  const actor = a.sim.snapshot().agents.find((v) => v.kind === "villager")!;
  const target = a.destinations[0];
  let reject = true;
  const shim: Sim = {
    tick: (n) => a.sim.tick(n),
    tickCount: () => a.sim.tickCount(),
    hash: () => a.sim.hash(),
    snapshot: () => a.sim.snapshot(),
    save: () => a.sim.save(),
    restore: (bytes) => a.sim.restore(bytes),
    command: (obj) => {
      const result = a.sim.command(obj);
      assert.ok(result.ok);
      return reject ? { ok: false, code: -1 } : result;
    },
  };
  const timeline = new ResidentTimeline(shim, a.destinations);
  const before = timeline.serialize();
  assert.throws(() => timeline.call(actor.id, target.id), /Resident call rejected/);
  assert.deepEqual(timeline.serialize(), before);
  assert.deepEqual(timeline.history(), []);
  reject = false;
  assert.deepEqual(timeline.call(actor.id, target.id), control.timeline.call(actor.id, target.id));
  assert.deepEqual(timeline.serialize(), control.timeline.serialize());
});

test("failed single-command rollback faults resident authority before any retry", async () => {
  const a = await setup();
  const actor = a.sim.snapshot().agents.find((v) => v.kind === "villager")!;
  let commands = 0;
  const shim: Sim = {
    tick: (n) => a.sim.tick(n),
    tickCount: () => a.sim.tickCount(),
    hash: () => a.sim.hash(),
    snapshot: () => a.sim.snapshot(),
    save: () => a.sim.save(),
    restore: () => false,
    command: (obj) => {
      commands++;
      assert.ok(a.sim.command(obj).ok);
      return { ok: false, code: -1 };
    },
  };
  const timeline = new ResidentTimeline(shim, a.destinations);
  assert.throws(() => timeline.call(actor.id, a.destinations[0].id), /rollback failed/);
  assert.throws(() => timeline.call(actor.id, a.destinations[0].id), /authority faulted/);
  assert.throws(() => timeline.idle(1), /authority faulted/);
  assert.throws(() => timeline.serialize(), /authority faulted/);
  assert.equal(commands, 1);
});

test("product resident forecast uses the actual isolated world and preserves the live root", async () => {
  const { forecastResident } = await import("./resident-futures.ts");
  const a = await setup();
  a.timeline.idle(15);
  const worldText = new TextDecoder().decode(bytes("public/living-atlas/world.json"));
  const source = {
    worldText,
    world: JSON.parse(worldText) as AtlasWorld,
    gridBytes: bytes("public/living-atlas/grid.bin"),
    residentBytes: bytes("public/living-atlas/og_sim.wasm"),
  };
  const root = {
    bytes: a.sim.save().slice(),
    tick: a.sim.tickCount(),
    hash: a.sim.hash(),
  };
  const actor = a.sim.snapshot().agents.find((v) => v.kind === "villager")!;
  const dest = a.destinations.find((d) => d.id === "barn")!;
  const result = await forecastResident(source, root, actor.id, {
    id: dest.id,
    pos: dest.poi.pos,
  });
  assert.equal(result.alternatives.length, 4);
  assert.equal(result.rootHash, root.hash);
  assert.equal(result.freshTicks + result.reusedTicks, 1920);
  assert.ok(result.reusedTicks > 0);
  assert.deepEqual(a.sim.save(), root.bytes);
  assert.equal(a.sim.hash(), root.hash);
  assert.deepEqual(a.timeline.history(), []);
  for (let i = 0; i < 4; i++) {
    const direct = await setup();
    assert.ok(direct.sim.restore(root.bytes));
    for (let t = 0; t < 480; t += 120) {
      if (i > 0 && t === (i - 1) * 120)
        assert.ok(
          direct.sim.command({
            cmd: "call",
            agent: actor.id,
            x: dest.poi.pos[0],
            z: dest.poi.pos[2],
          }).ok,
        );
      direct.sim.tick(120);
    }
    assert.equal(result.alternatives[i].hash, direct.sim.hash());
    const p = direct.sim.snapshot().agents.find((v) => v.id === actor.id)!.pos;
    assert.equal(
      result.alternatives[i].distance,
      Math.hypot(p[0] - dest.poi.pos[0], p[2] - dest.poi.pos[2]),
    );
  }
  await assert.rejects(
    forecastResident(source, root, 999999, { id: dest.id, pos: dest.poi.pos }),
    /refused/,
  );
  const corrupt = { ...source, gridBytes: source.gridBytes.slice(0) };
  new Uint8Array(corrupt.gridBytes)[0] ^= 1;
  await assert.rejects(
    forecastResident(corrupt, root, actor.id, {
      id: dest.id,
      pos: dest.poi.pos,
    }),
    /source binding/,
  );
  console.log("PRODUCT_FUTURES", JSON.stringify(result));
});

test("resident forecast session reuses exact roots and does not mutate live timeline", async () => {
  const { createResidentForecastSession } = await import("./resident-futures.ts");
  const a = await setup();
  const worldText = new TextDecoder().decode(bytes("public/living-atlas/world.json"));
  const source = {
    worldText,
    world: JSON.parse(worldText) as AtlasWorld,
    gridBytes: bytes("public/living-atlas/grid.bin"),
    residentBytes: bytes("public/living-atlas/og_sim.wasm"),
  };
  const forecast = await createResidentForecastSession(source);
  const actor = a.sim.snapshot().agents.find((v) => v.kind === "villager")!;
  const dest = a.destinations.find((d) => d.id === "barn")!;
  const target = { id: dest.id, pos: dest.poi.pos };
  const capture = () => ({
    bytes: a.sim.save().slice(),
    tick: a.sim.tickCount(),
    hash: a.sim.hash(),
  });
  const root = capture();
  const first = forecast(root, actor.id, target),
    second = forecast(root, actor.id, target);
  assert.deepEqual(first.alternatives, second.alternatives);
  assert.equal(second.rootReused, true);
  assert.equal(second.freshTicks, 0);
  assert.equal(second.verificationFreshTicks, 0);
  assert.equal(second.verificationReusedTicks, 1920);
  assert.equal(second.reusedTicks, 1920);
  a.timeline.idle(120);
  const advanced = capture();
  const next = forecast(advanced, actor.id, target);
  assert.equal(next.rootReused, true);
  assert.ok(next.freshTicks < first.freshTicks);
  assert.deepEqual(a.sim.save(), advanced.bytes);
  assert.deepEqual(a.timeline.history(), []);
  const returned = forecast(root, actor.id, target);
  assert.equal(returned.freshTicks, 0);
  assert.deepEqual(returned.alternatives, first.alternatives);
});

test("component path forecast uses candidate only for prediction and matches original replay", async () => {
  const { createResidentForecastSession } = await import("./resident-futures.ts");
  const a = await setup();
  const worldText = new TextDecoder().decode(bytes("public/living-atlas/world.json"));
  const source = {
    worldText,
    world: JSON.parse(worldText) as AtlasWorld,
    gridBytes: bytes("public/living-atlas/grid.bin"),
    residentBytes: bytes("public/living-atlas/og_sim.wasm"),
  };
  const candidate = {
    ...source,
    componentBytes: bytes("src/lib/atlas/og_sim_component_candidate.wasm"),
  };
  const old = await createResidentForecastSession(source),
    fresh = await createResidentForecastSession(candidate);
  const actor = a.sim.snapshot().agents.find((v) => v.kind === "villager")!;
  let reused = 0;
  for (const tick of [0, 7, 113]) {
    a.timeline.idle(tick);
    const root = {
      bytes: a.sim.save().slice(),
      tick: a.sim.tickCount(),
      hash: a.sim.hash(),
    };
    for (const dest of a.destinations.slice(0, 3)) {
      const target = { id: dest.id, pos: dest.poi.pos },
        baseline = old(root, actor.id, target),
        optimized = fresh(root, actor.id, target);
      assert.deepEqual(optimized.alternatives, baseline.alternatives);
      assert.equal(optimized.predictionEngine, "component-path");
      assert.equal(baseline.predictionEngine, "original");
      reused += optimized.pathsReused;
      assert.deepEqual(a.sim.save(), root.bytes);
      assert.deepEqual(a.timeline.history(), []);
    }
  }
  assert.ok(reused > 0);
  const corrupt = {
    ...candidate,
    componentBytes: candidate.componentBytes.slice(0),
  };
  new Uint8Array(corrupt.componentBytes)[0] ^= 1;
  await assert.rejects(createResidentForecastSession(corrupt), /source binding/);
  console.log(
    "COMPONENT_PRODUCT",
    JSON.stringify({ requests: 9, alternatives: 36, reusedPaths: reused }),
  );
});

test("joint survey forecast replays flight and actual survey task observations without live mutation", async () => {
  const { forecastSurvey } = await import("./survey-futures.ts");
  const a = await setup();
  a.timeline.idle(15);
  const plan = a.flight.preview(visits);
  const worldText = new TextDecoder().decode(bytes("public/living-atlas/world.json"));
  const source = {
    worldText,
    world: JSON.parse(worldText) as AtlasWorld,
    gridBytes: bytes("public/living-atlas/grid.bin"),
    residentBytes: bytes("public/living-atlas/og_sim.wasm"),
    componentBytes: bytes("src/lib/atlas/og_sim_component_candidate.wasm"),
  };
  const root = {
    bytes: a.sim.save(),
    tick: a.timeline.tick,
    hash: a.timeline.hash,
  };
  const input = {
    root,
    journal: a.timeline.serialize(),
    flightHistory: a.flight.serialize(),
    plan,
    flightBytes: bytes("src/lib/authority/warp_core.wasm"),
    pack: bytes("public/living-atlas/world.wfa"),
  };
  const forecast = await forecastSurvey(source, input);
  assert.equal(forecast.predictionEngine, "component-path");
  assert.equal(forecast.flightEnd, plan.end);
  assert.equal(forecast.dispatchTick, 15 + Math.floor(plan.ticks / 2));
  assert.equal(forecast.assignments.length, 3);
  assert.deepEqual(a.sim.save(), root.bytes);
  assert.deepEqual(a.timeline.serialize(), input.journal);
  assert.equal(a.flight.serialize(), input.flightHistory);
  assert.equal(a.flight.pose().digest, plan.start);
  a.timeline.startFlight(plan);
  a.flight.approve(plan.id);
  let receipt = null;
  while (a.flight.running) {
    const before = a.flight.pose().tick;
    receipt = a.flight.advance(120);
    a.timeline.flightTicks(a.flight.pose().tick - before);
  }
  assert.ok(receipt);
  a.timeline.endFlight(receipt);
  assert.equal(a.timeline.hash, forecast.dispatchHash);
  const assignments = a.timeline.dispatchSurvey(receipt);
  for (let i = 0; i < 4; i++) a.timeline.idle(120);
  assert.equal(a.timeline.hash, forecast.endHash);
  assert.equal(a.timeline.tick, forecast.endTick);
  assert.deepEqual(
    forecast.assignments,
    assignments.map((x) => ({
      assignment: x.assignment,
      task: a.timeline.history().find((t) => t.id === x.task.id),
    })),
  );
  assert.equal(forecast.exactBoundaries, Math.ceil(plan.ticks / 120) + 2 + 17);
  assert.equal(forecast.sharedResidentTicks, 120);
  assert.deepEqual(
    forecast.alternatives.map((x) => x.delayTicks),
    [0, 120, 240],
  );
  assert.ok(forecast.alternatives.every((x) => x.endTick === forecast.endTick && x.total === 3));
  console.log("JOINT_SURVEY_FORECAST", JSON.stringify(forecast));
});
test("joint survey refuses changed root and forged flight receipt before dispatch", async () => {
  const { forecastSurvey } = await import("./survey-futures.ts");
  const a = await setup(),
    p = a.flight.preview(visits);
  const worldText = new TextDecoder().decode(bytes("public/living-atlas/world.json"));
  const source = {
    worldText,
    world: JSON.parse(worldText) as AtlasWorld,
    gridBytes: bytes("public/living-atlas/grid.bin"),
    residentBytes: bytes("public/living-atlas/og_sim.wasm"),
  };
  const root = {
    bytes: a.sim.save(),
    tick: a.timeline.tick,
    hash: a.timeline.hash,
  };
  const input = {
    root,
    journal: a.timeline.serialize(),
    flightHistory: a.flight.serialize(),
    plan: p,
    flightBytes: bytes("src/lib/authority/warp_core.wasm"),
    pack: bytes("public/living-atlas/world.wfa"),
  };
  const bad = root.bytes.slice();
  bad[bad.length - 1] ^= 1;
  await assert.rejects(
    forecastSurvey(source, { ...input, root: { ...root, bytes: bad } }),
    /root mismatch/,
  );
  await assert.rejects(
    forecastSurvey(source, {
      ...input,
      plan: { ...p, end: "0000000000000000" },
    }),
    /flight preview mismatch/,
  );
  const corrupt = source.residentBytes.slice(0);
  new Uint8Array(corrupt)[0] ^= 1;
  await assert.rejects(
    forecastSurvey({ ...source, residentBytes: corrupt }, input),
    /asset binding/,
  );
  assert.deepEqual(a.sim.save(), root.bytes);
  assert.equal(a.flight.pose().digest, p.start);
});

test("reusable forecast fork is parent-bound and resets tasks and exact state", async () => {
  const parent = await setup(),
    branch = await setup(),
    unrelated = await setup();
  const actor = parent.sim.snapshot().agents.find((v) => v.kind === "villager")!;
  const fork = parent.timeline.forkForecast(branch.sim);
  fork.call(actor.id, parent.destinations[0].id);
  fork.idle(120);
  assert.notDeepEqual(fork.history(), parent.timeline.history());
  const before = parent.sim.save();
  assert.throws(() => parent.timeline.rebaseForecastFork(unrelated.timeline), /fork unavailable/);
  assert.throws(() => unrelated.timeline.rebaseForecastFork(fork), /fork unavailable/);
  parent.timeline.idle(7);
  parent.timeline.rebaseForecastFork(fork);
  assert.deepEqual(fork.serialize(), parent.timeline.serialize());
  assert.deepEqual(fork.history(), parent.timeline.history());
  assert.deepEqual(branch.sim.save(), parent.sim.save());
  assert.notDeepEqual(parent.sim.save(), before);
  // A failed exact restore must not leave the fork usable.
  branch.sim.restore = () => false;
  assert.throws(() => parent.timeline.rebaseForecastFork(fork), /fork state mismatch/);
  assert.throws(() => fork.idle(1), /faulted/);
  parent.timeline.idle(1);
});

test("prepared survey session binds copied sources and isolates successive requests", async () => {
  const { createSurveyForecastSession } = await import("./survey-futures.ts");
  const a = await setup();
  const worldText = new TextDecoder().decode(bytes("public/living-atlas/world.json"));
  const source = {
    worldText,
    world: JSON.parse(worldText) as AtlasWorld,
    gridBytes: bytes("public/living-atlas/grid.bin"),
    residentBytes: bytes("public/living-atlas/og_sim.wasm"),
    componentBytes: bytes("src/lib/atlas/og_sim_component_candidate.wasm"),
  };
  const session = await createSurveyForecastSession(source);
  const plan = a.flight.preview([{ id: "barn", dwell: 1 }]);
  const capture = () => ({
    root: { bytes: a.sim.save(), tick: a.timeline.tick, hash: a.timeline.hash },
    journal: a.timeline.serialize(),
    flightHistory: a.flight.serialize(),
    plan,
    flightBytes: bytes("src/lib/authority/warp_core.wasm"),
    pack: bytes("public/living-atlas/world.wfa"),
  });
  const first = capture(),
    result = await session(first);
  new Uint8Array(source.residentBytes)[0] ^= 1;
  new Uint8Array(source.componentBytes)[0] ^= 1;
  new Uint8Array(source.gridBytes)[0] ^= 1;
  a.timeline.idle(7);
  const second = capture(),
    next = await session(second);
  assert.equal(next.rootTick, 7);
  assert.notEqual(next.rootHash, result.rootHash);
  assert.deepEqual(await session(first), result);
  assert.deepEqual(a.sim.save(), second.root.bytes);
  assert.deepEqual(a.timeline.serialize(), second.journal);
});

test("Rust survey schedule extends the existing forecast and preserves independent branches", async () => {
  const { createSurveyForecastSession } = await import("./survey-futures.ts");
  const a = await setup();
  const worldText = new TextDecoder().decode(bytes("public/living-atlas/world.json"));
  const source = {
    worldText,
    world: JSON.parse(worldText) as AtlasWorld,
    gridBytes: bytes("public/living-atlas/grid.bin"),
    residentBytes: bytes("public/living-atlas/og_sim.wasm"),
    componentBytes: bytes("src/lib/atlas/og_sim_component_candidate.wasm"),
  };
  const plan = a.flight.preview([{ id: "barn", dwell: 1 }]);
  const root = { bytes: a.sim.save(), tick: a.timeline.tick, hash: a.timeline.hash };
  const input = {
    root,
    journal: a.timeline.serialize(),
    flightHistory: a.flight.serialize(),
    plan,
    flightBytes: bytes("src/lib/authority/warp_core.wasm"),
    pack: bytes("public/living-atlas/world.wfa"),
  };
  const session = await createSurveyForecastSession(source);
  const schedule = a.flight.surveySchedule(480, 120, [360, 0, 240, 120]);
  assert.deepEqual(
    schedule.branches.map((b) => b.delay),
    [0, 120, 240, 360],
  );
  assert.equal(schedule.denseTicks, 1920);
  assert.equal(schedule.actualTicks, 1560);
  assert.equal(schedule.reusedTicks, 360);
  const extended = await session({ ...input, delays: [0, 120, 240, 360] });
  assert.equal(extended.sharedResidentTicks, 360);
  assert.deepEqual(
    extended.alternatives.map((b) => b.delayTicks),
    [0, 120, 240, 360],
  );
  const standalone = await session({ ...input, delays: [360] });
  assert.equal(standalone.sharedResidentTicks, 0);
  assert.deepEqual(standalone.alternatives[0], extended.alternatives[3]);
  for (const delays of [[], [0, 0], [1], [480], [-120], [NaN]])
    await assert.rejects(session({ ...input, delays }), /Invalid survey schedule/);
  const corrupt = input.flightBytes.slice(0);
  new Uint8Array(corrupt)[0] ^= 1;
  await assert.rejects(session({ ...input, flightBytes: corrupt }), /asset binding/);
  assert.deepEqual(a.sim.save(), root.bytes);
  assert.deepEqual(a.timeline.serialize(), input.journal);
  assert.equal(a.flight.serialize(), input.flightHistory);
});

test("adaptive kernel policy requires three material matched wins and bounds exploration", async () => {
  const { KernelSelector, assertKernelParity, comparableKernelWork } =
    await import("./kernel-selection.ts");
  for (const [a, b, next] of [
    [70, 100, "original"],
    [100, 70, "component-path"],
  ] as const) {
    const k = new KernelSelector();
    assert.equal(k.observe(a, b, true).status, "calibrating");
    assert.equal(k.observe(a, b, true).status, "calibrating");
    assert.deepEqual(k.observe(a, b, true), { status: "selected", next, samples: 3, probes: 3 });
    assert.throws(() => k.observe(a, b, true), /closed/);
  }
  const tie = new KernelSelector();
  tie.observe(100, 100, true);
  tie.observe(75, 100, true);
  assert.equal(tie.observe(120, 100, true).status, "inconclusive");
  assert.equal(tie.selection.next, "component-path");
  const invalid = new KernelSelector();
  invalid.observe(NaN, 100, true);
  invalid.observe(0.1, 100, true);
  invalid.observe(100, 100, false);
  assert.deepEqual(invalid.observe(100, 100, true), {
    status: "inconclusive",
    next: "component-path",
    samples: 1,
    probes: 4,
  });
  const work = {
    ticks: 120,
    commands: 1,
    restores: 1,
    cacheHits: 1,
    reusedTicks: 120,
    reusedCommands: 0,
    reset: false,
    stateJoins: 0,
    rootReused: false,
  };
  assert.ok(comparableKernelWork(work, { ...work }));
  assert.ok(!comparableKernelWork({ ...work, ticks: 0 }, { ...work, ticks: 0 }));
  assert.ok(!comparableKernelWork(work, { ...work, restores: 2 }));
  const left = [
    {
      completed: true,
      trace: [
        {
          receipt: {
            kind: "ticks" as const,
            code: null,
            refused: false,
            reason: null,
            tick: 120,
            hash: "1234567890abcdef",
          },
          bytes: new Uint8Array([0, 1, 2]),
        },
      ],
    },
  ];
  const right = structuredClone(left);
  assert.doesNotThrow(() => assertKernelParity(left, right));
  right[0].trace[0].bytes[1] ^= 1;
  assert.throws(() => assertKernelParity(left, right), /parity/);
  right[0].trace[0].bytes[1] ^= 1;
  right[0].trace[0].receipt.tick++;
  assert.throws(() => assertKernelParity(left, right), /parity/);
});
test("adaptive resident forecast selects only verified routes, bounds probes and preserves warm exact roots", async () => {
  const { createResidentForecastSession } = await import("./resident-futures.ts");
  const a = await setup();
  const worldText = new TextDecoder().decode(bytes("public/living-atlas/world.json"));
  const source = {
    worldText,
    world: JSON.parse(worldText) as AtlasWorld,
    gridBytes: bytes("public/living-atlas/grid.bin"),
    residentBytes: bytes("public/living-atlas/og_sim.wasm"),
    componentBytes: bytes("src/lib/atlas/og_sim_component_candidate.wasm"),
  };
  const fixed = await createResidentForecastSession(source),
    adaptive = await createResidentForecastSession(source, { adaptive: true });
  const actor = a.sim.snapshot().agents.find((v) => v.kind === "villager")!,
    dest = a.destinations[0],
    target = { id: dest.id, pos: dest.poi.pos };
  const rows = [];
  let last: ReturnType<typeof adaptive> | undefined;
  for (const dt of [0, 7, 113, 120, 7, 0]) {
    a.timeline.idle(dt);
    const root = { bytes: a.sim.save(), tick: a.timeline.tick, hash: a.timeline.hash };
    const expected = fixed(root, actor.id, target),
      actual = adaptive(root, actor.id, target);
    assert.deepEqual(actual.alternatives, expected.alternatives);
    assert.ok(actual.kernelSelection);
    assert.ok(actual.kernelSelection.probes <= 4);
    if (last?.kernelSelection?.status !== "calibrating" && last) {
      assert.equal(actual.predictionEngine, last.kernelSelection?.next);
      assert.deepEqual(actual.kernelSelection, last.kernelSelection);
    }
    if (dt === 0 && last) {
      assert.equal(actual.freshTicks, 0);
      assert.equal(actual.verificationFreshTicks, 0);
    }
    rows.push({
      tick: root.tick,
      route: actual.predictionEngine,
      selection: actual.kernelSelection,
      pair: actual.pairedTiming ?? null,
      freshTicks: actual.freshTicks,
      verifiedFreshTicks: actual.verificationFreshTicks,
    });
    assert.deepEqual(a.sim.save(), root.bytes);
    assert.deepEqual(a.timeline.history(), []);
    last = actual;
  }
  assert.notEqual(last?.kernelSelection?.status, "calibrating");
  const original = await createResidentForecastSession(
    { ...source, componentBytes: undefined },
    { adaptive: true },
  );
  const root = { bytes: a.sim.save(), tick: a.timeline.tick, hash: a.timeline.hash };
  assert.deepEqual(original(root, actor.id, target).kernelSelection, {
    status: "single-route",
    next: "original",
    samples: 0,
    probes: 0,
  });
  console.log(
    "ADAPTIVE_KERNEL_PRODUCT",
    JSON.stringify({ rows, exactAlternatives: rows.length * 4, unchangedLive: true }),
  );
});

test("shared prepared resident sources compile once across survey and resident modes", async () => {
  const {
    prepareResidentExecution,
    createPreparedResidentForecastSession,
    createResidentForecastSession,
  } = await import("./resident-futures.ts");
  const { createPreparedSurveyForecastSession, createSurveyForecastSession } =
    await import("./survey-futures.ts");
  const a = await setup();
  const worldText = new TextDecoder().decode(bytes("public/living-atlas/world.json"));
  const source = {
    worldText,
    world: JSON.parse(worldText) as AtlasWorld,
    gridBytes: bytes("public/living-atlas/grid.bin"),
    residentBytes: bytes("public/living-atlas/og_sim.wasm"),
    componentBytes: bytes("src/lib/atlas/og_sim_component_candidate.wasm"),
  };
  const plan = a.flight.preview([{ id: "barn", dwell: 1 }]),
    root = { bytes: a.sim.save(), tick: a.timeline.tick, hash: a.timeline.hash };
  const input = {
    root,
    journal: a.timeline.serialize(),
    flightHistory: a.flight.serialize(),
    plan,
    flightBytes: bytes("src/lib/authority/warp_core.wasm"),
    pack: bytes("public/living-atlas/world.wfa"),
  };
  const actor = a.sim.snapshot().agents.find((v) => v.kind === "villager")!,
    dest = a.destinations[0],
    target = { id: dest.id, pos: dest.poi.pos };
  const baseline = (await createResidentForecastSession(source))(root, actor.id, target);
  const baselineSurvey = await (await createSurveyForecastSession(source))(input);
  const compile = WebAssembly.compile;
  let compiled = 0;
  WebAssembly.compile = async function (...args: Parameters<typeof compile>) {
    const module = await compile.apply(WebAssembly, args);
    if (WebAssembly.Module.exports(module).some((e) => e.name === "og_create")) compiled++;
    return module;
  };
  try {
    const prepared = await prepareResidentExecution(source);
    assert.equal(compiled, 2);
    const untouched = await prepared.original.instantiate(),
      changed = await prepared.original.instantiate();
    const saved = untouched.save!();
    changed.tick(120);
    assert.deepEqual(untouched.save!(), saved);
    assert.notEqual(changed.hash!(), untouched.hash!());
    await assert.rejects(prepared.candidate.createVerifier(), /original execution/);
    new Uint8Array(source.residentBytes)[0] ^= 1;
    new Uint8Array(source.componentBytes)[0] ^= 1;
    new Uint8Array(source.gridBytes)[0] ^= 1;
    const survey = createPreparedSurveyForecastSession(prepared);
    assert.deepEqual(await survey(input), baselineSurvey);
    const normal = await createPreparedResidentForecastSession(prepared);
    assert.deepEqual(normal(root, actor.id, target), baseline);
    const adaptive = await createPreparedResidentForecastSession(prepared, { adaptive: true });
    assert.deepEqual(adaptive(root, actor.id, target).alternatives, baseline.alternatives);
    const back = await createPreparedResidentForecastSession(prepared);
    assert.deepEqual(back(root, actor.id, target), baseline);
    assert.deepEqual(await survey(input), baselineSurvey);
    assert.equal(compiled, 2);
    assert.deepEqual(a.sim.save(), root.bytes);
    assert.deepEqual(a.timeline.serialize(), input.journal);
    await assert.rejects(prepareResidentExecution(source), /asset binding/);
    console.log(
      "SHARED_SOURCE_PRODUCT",
      JSON.stringify({ residentCompiles: compiled, requests: 5, exact: true, isolated: true }),
    );
  } finally {
    WebAssembly.compile = compile;
  }
});

test("verified survey memory reuses only exact captured roots, plans and journals", async () => {
  const { prepareResidentExecution } = await import("./resident-futures.ts");
  const { createPreparedSurveyForecastSession } = await import("./survey-futures.ts");
  const a = await setup();
  const worldText = new TextDecoder().decode(bytes("public/living-atlas/world.json"));
  const source = {
    worldText,
    world: JSON.parse(worldText) as AtlasWorld,
    gridBytes: bytes("public/living-atlas/grid.bin"),
    residentBytes: bytes("public/living-atlas/og_sim.wasm"),
    componentBytes: bytes("src/lib/atlas/og_sim_component_candidate.wasm"),
  };
  const prepared = await prepareResidentExecution(source);
  const session = createPreparedSurveyForecastSession(prepared, { reportMemory: true });
  const { id, visits, start, end, ticks, arrivals } = a.flight.preview([{ id: "barn", dwell: 1 }]);
  const root = { bytes: a.sim.save(), tick: a.timeline.tick, hash: a.timeline.hash };
  const input = {
    root,
    journal: a.timeline.serialize(),
    flightHistory: a.flight.serialize(),
    plan: { id, visits, start, end, ticks, arrivals },
    flightBytes: bytes("src/lib/authority/warp_core.wasm"),
    pack: bytes("public/living-atlas/world.wfa"),
  };
  const cold = await session(input);
  assert.equal(cold.memory?.reusedAlternatives, 0);
  assert.equal(cold.memory?.freshBoundaries, cold.exactBoundaries);
  const original = structuredClone(cold.alternatives);
  cold.alternatives[0].endHash = "tampered";
  const extended = await session({ ...input, delays: [0, 120, 240, 360] });
  assert.equal(extended.memory?.reusedAlternatives, 3);
  assert.deepEqual(extended.alternatives.slice(0, 3), original);
  const independent = await createPreparedSurveyForecastSession(prepared)({
    ...input,
    delays: [0, 120, 240, 360],
  });
  const { memory, ...plain } = extended;
  assert.deepEqual(plain, independent);
  assert.ok(memory!.freshBoundaries < extended.exactBoundaries);
  const warm = await session(input);
  assert.deepEqual(warm.memory, { reusedAlternatives: 3, freshBoundaries: 0 });
  assert.deepEqual(warm.alternatives, original);
  const corrupted = root.bytes.slice();
  corrupted[corrupted.length - 1] ^= 1;
  await assert.rejects(session({ ...input, root: { ...root, bytes: corrupted } }), /root mismatch/);
  await assert.rejects(
    session({ ...input, plan: { ...input.plan, end: "0000000000000000" } }),
    /flight preview mismatch/,
  );
  await assert.rejects(
    session({ ...input, journal: { ...input.journal, hash: "0000000000000000" } }),
    /root or itinerary binding/,
  );
  const badFlight = input.flightBytes.slice(0);
  new Uint8Array(badFlight)[0] ^= 1;
  await assert.rejects(session({ ...input, flightBytes: badFlight }), /asset binding/);
  await assert.rejects(session({ ...input, delays: [0, 0] }), /Invalid survey schedule/);
  assert.deepEqual(a.sim.save(), root.bytes);
  assert.deepEqual(a.timeline.serialize(), input.journal);
  a.timeline.idle(7);
  const changed = {
    ...input,
    root: { bytes: a.sim.save(), tick: a.timeline.tick, hash: a.timeline.hash },
    journal: a.timeline.serialize(),
  };
  assert.equal((await session(changed)).memory?.reusedAlternatives, 0);
  assert.equal((await session(input)).memory?.reusedAlternatives, 0);
  console.log(
    "SURVEY_MEMORY",
    JSON.stringify({
      cold: cold.memory,
      extended: extended.memory,
      warm: warm.memory,
      extendedBoundaries: extended.exactBoundaries,
    }),
  );
});
