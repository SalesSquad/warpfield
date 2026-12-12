import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { AtlasFlight, STORE_KEY } from "./authority.ts";
import { PlanLibrary } from "./plan-library.ts";
import { AtlasCheckpoint } from "./checkpoint.ts";
import { atlasPin } from "./pin.ts";
import type { Destination, Vec3 } from "./assets.ts";
const root = new URL("../../../", import.meta.url);
const bytes = (p: string) => Uint8Array.from(readFileSync(new URL(p, root))).buffer;
const sha = (b: ArrayBuffer) => createHash("sha256").update(new Uint8Array(b)).digest("hex");
async function create() {
  const flightBytes = bytes("src/lib/authority/warp_core.wasm"),
    pack = bytes("public/living-atlas/world.wfa");
  assert.equal(sha(flightBytes), atlasPin.flightSha256);
  assert.equal(sha(pack), atlasPin.packSha256);
  const destinations = atlasPin.destinations.map((d) => ({
    ...d,
    position: d.position as Vec3,
    poi: { id: d.id, kind: "unused", pos: [0, 0, 0], region: 0, node: "unused" },
  })) as Destination[];
  return AtlasFlight.create({ flightBytes, pack, destinations });
}
const visits = [
  { id: "barn", dwell: 3 },
  { id: "berries-1", dwell: 3 },
  { id: "berries-2", dwell: 3 },
];
function complete(f: AtlasFlight) {
  let r = null;
  while (f.running) r = f.advance(120);
  return r!;
}
test("actual 3-stop preview, exact live authority and terminal evidence", async () => {
  const f = await create(),
    before = f.pose(),
    p = f.preview(visits);
  assert.deepEqual(f.pose(), before);
  assert.equal(p.ticks, 415);
  assert.equal(p.end, "36f3596972efa2d6");
  p.points[1][0] += 999999;
  f.approve(p.id);
  const r = complete(f);
  assert.equal(r.status, "verified");
  assert.equal(r.actualEnd, p.end);
  assert.deepEqual(
    r.completedVisits,
    visits.map((v) => v.id),
  );
  const fresh = await create();
  assert.deepEqual(fresh.restore(f.serialize()), f.history());
  assert.deepEqual(fresh.pose(), f.pose());
});
test("edited/cancelled plans and partial progress restore", async () => {
  const f = await create(),
    a = f.preview(visits);
  f.invalidate();
  assert.throws(() => f.approve(a.id), /Stale/);
  const b = f.preview(visits);
  f.approve(b.id);
  f.advance(15);
  const r = f.cancel()!;
  assert.equal(r.status, "interrupted");
  assert.equal(r.executedTicks, 15);
  const next = f.preview(visits);
  f.approve(next.id);
  complete(f);
  const fresh = await create();
  fresh.restore(f.serialize());
  assert.deepEqual(fresh.pose(), f.pose());
  assert.equal(fresh.history().length, 2);
});
test("reject modified world pin and history receipt", async () => {
  const f = await create(),
    p = f.preview(visits);
  f.approve(p.id);
  complete(f);
  const h = JSON.parse(f.serialize());
  h.receipts[0].actualEnd = "0000000000000000";
  const fresh = await create();
  assert.throws(() => fresh.restore(JSON.stringify(h)), /replay mismatch/);
  const another = await create();
  assert.throws(() => another.preview([{ id: "not-a-real-place", dwell: 3 }]), /Invalid visit/);
});

test("real WASM reuses edited itinerary prefix and retains exact cold plan", async () => {
  const f = await create();
  const baseline = f.preview(visits);
  assert.equal(baseline.reusedWork, 0);
  const second = f.preview(visits);
  assert.equal(second.reusedWork, baseline.work);
  assert.equal(second.reusedVisits, 3);
  assert.equal(second.end, baseline.end);
  assert.deepEqual(second.points, baseline.points);
  const edited = [...visits.slice(0, 2), { id: "school", dwell: 3 }];
  const reused = f.preview(edited);
  const cold = (await create()).preview(edited);
  assert.equal(reused.reusedVisits, 2);
  assert.ok(reused.reusedWork > 0);
  assert.deepEqual(reused.points, cold.points);
  assert.deepEqual(reused.arrivals, cold.arrivals);
  assert.equal(reused.end, cold.end);
  assert.equal(reused.work, cold.work);
  f.approve(reused.id);
  assert.equal(complete(f).actualEnd, cold.end);
  assert.equal(f.preview(edited).reusedVisits, 0);
});

test("replay-compatible WASM upgrade preserves append-only legacy receipts", async () => {
  const legacy = "b529a8e66c8b4cc65785bdf79a7d6af5b5c2a8e2968159db2a532ce50bfc6f5f";
  assert.ok(STORE_KEY.endsWith(legacy));
  const f = await create();
  const p = f.preview(visits);
  f.approve(p.id);
  complete(f);
  const old = JSON.parse(f.serialize());
  old.flightSha256 = legacy;
  old.receipts[0].flightSha256 = legacy;
  // The actual V3 binary pin remains accepted after the V4 upgrade.
  const v3 = structuredClone(old);
  v3.flightSha256 = "1247e0b06c5a75fb0c8f257b1ab8acc5e5ae5f952c47be2c732ca8a7ea48aebb";
  v3.receipts[0].flightSha256 = v3.flightSha256;
  const v3Restored = await create();
  v3Restored.restore(JSON.stringify(v3));
  assert.deepEqual(v3Restored.history(), v3.receipts);
  assert.deepEqual(v3Restored.pose(), f.pose());
  const v4 = structuredClone(old);
  v4.flightSha256 = "ba6253fc8b40e87860bebda76870dd9decbe0699ffdee6f8aeaf53a4bc029ceb";
  v4.receipts[0].flightSha256 = v4.flightSha256;
  const v4Restored = await create();
  assert.equal(v4Restored.enablePublishedCatalog(), 81);
  v4Restored.restore(JSON.stringify(v4));
  assert.deepEqual(v4Restored.history(), v4.receipts);
  assert.deepEqual(v4Restored.pose(), f.pose());
  const previous = structuredClone(old);
  previous.flightSha256 = "77cdd01fb8d576f22a6e0ff68c936c5c49256e96e5ae6371fb076c09a69c9f10";
  previous.receipts[0].flightSha256 = previous.flightSha256;
  const previousRestored = await create();
  previousRestored.restore(JSON.stringify(previous));
  assert.deepEqual(previousRestored.history(), previous.receipts);
  assert.deepEqual(previousRestored.pose(), f.pose());
  const residentPrevious = structuredClone(old);
  residentPrevious.flightSha256 = "ba1ff2c933137ba4433bbb57c909bd5b9142598d74bd7fe67766bd504f8b3a54";
  residentPrevious.receipts[0].flightSha256 = residentPrevious.flightSha256;
  const residentRestored = await create();
  residentRestored.restore(JSON.stringify(residentPrevious));
  assert.deepEqual(residentRestored.history(), residentPrevious.receipts);
  assert.deepEqual(residentRestored.pose(), f.pose());
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
  };
  let n = 0;
  const store = new AtlasCheckpoint(storage, STORE_KEY, () => String(++n));
  store.save(JSON.stringify(old));
  const restored = await create();
  restored.restore(store.load()!);
  assert.deepEqual(restored.history(), old.receipts);
  assert.equal(restored.pose().digest, f.pose().digest);
  const next = restored.preview([{ id: "school", dwell: 3 }]);
  restored.approve(next.id);
  complete(restored);
  const result = store.save(restored.serialize());
  assert.equal(result.reusedParts, 1);
  assert.equal(result.newParts, 1);
  const fresh = await create();
  fresh.restore(store.load()!);
  assert.deepEqual(fresh.history(), restored.history());
  const bad = structuredClone(old);
  bad.receipts[0].actualEnd = "0000000000000000";
  await assert.rejects(
    async () => (await create()).restore(JSON.stringify(bad)),
    /replay mismatch/,
  );
});

test("real WASM solution graph reopens older branches and isolates authority root", async () => {
  const f = await create();
  const routes = [
    visits,
    [...visits.slice(0, 1), { id: "school", dwell: 3 }],
    [{ id: "market-2", dwell: 3 }],
  ];
  const first = f.preview(routes[0]);
  const root = f.pose();
  for (const route of routes.slice(1)) {
    const p = f.preview(route);
    const cold = (await create()).preview(route);
    assert.deepEqual(p.points, cold.points);
    assert.equal(p.end, cold.end);
  }
  const again = f.preview(routes[0]);
  assert.equal(again.reusedVisits, 3);
  assert.equal(again.reusedWork, first.work);
  assert.deepEqual(again.points, first.points);
  assert.equal(again.end, first.end);
  assert.deepEqual(f.pose(), root);
  assert.throws(() => f.approve(first.id), /Stale approval/);
  f.approve(again.id);
  assert.equal(complete(f).actualEnd, first.end);
  assert.equal(f.preview(routes[0]).reusedVisits, 0);
});

test("saved plan library requalifies on a fresh instance without transferring authority", async () => {
  const original = await create();
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
  };
  const library = new PlanLibrary(storage);
  const first = original.preview(visits);
  library.remember(first.visits);
  const changed = visits.map((v, i) => ({ ...v, dwell: 15 + i }));
  const warm = original.preview(changed);
  const cold = (await create()).preview(changed);
  assert.equal(warm.reusedVisits, 3);
  assert.equal(warm.reusedWork, cold.work);
  assert.deepEqual(warm.points, cold.points);
  assert.deepEqual(warm.arrivals, cold.arrivals);
  assert.equal(warm.end, cold.end);
  const fresh = await create();
  const root = fresh.pose();
  assert.equal(fresh.warmHints(new PlanLibrary(storage).list()), 1);
  assert.deepEqual(fresh.pose(), root);
  assert.deepEqual(fresh.history(), []);
  assert.throws(() => fresh.approve(first.id), /Stale approval/);
  const p = fresh.preview(changed);
  assert.equal(p.id, "mission-1");
  assert.equal(p.reusedWork, cold.work);
  assert.equal(p.end, cold.end);
  fresh.approve(p.id);
  assert.equal(complete(fresh).actualEnd, cold.end);
});

test("prewarm is bounded and cannot replace pending approval or running flight", async () => {
  const f = await create();
  const root = f.pose();
  const routes = Array.from({ length: 6 }, (_, i) => visits.map((v) => ({ ...v, dwell: 5 + i })));
  assert.equal(f.warmHints(routes), 4);
  assert.deepEqual(f.pose(), root);
  const p = f.preview(visits);
  assert.equal(f.warmHints(routes), 0);
  f.approve(p.id);
  assert.equal(f.warmHints(routes), 0);
  assert.equal(complete(f).actualEnd, p.end);
});

test("executed prefix permits exact reuse from the new physical root", async () => {
  const warm = await create(),
    cold = await create();
  const seed = warm.preview(visits);
  const initial = warm.pose();
  warm.approve(seed.id);
  let remaining = seed.arrivals[0];
  while (remaining > 0) {
    const n = Math.min(120, remaining);
    warm.advance(n);
    remaining -= n;
  }
  warm.cancel();
  const first = cold.preview(visits.slice(0, 1));
  cold.approve(first.id);
  complete(cold);
  assert.deepEqual(warm.pose(), cold.pose());
  assert.notDeepEqual(warm.pose(), initial);
  const rest = visits.slice(1).map((v, i) => ({ ...v, dwell: 17 + i }));
  const expected = cold.preview(rest),
    actual = warm.preview(rest);
  assert.equal(actual.reusedVisits, 2);
  assert.equal(actual.reusedWork, expected.work);
  assert.equal(actual.start, expected.start);
  assert.equal(actual.end, expected.end);
  assert.deepEqual(actual.points, expected.points);
  assert.deepEqual(actual.arrivals, expected.arrivals);
  assert.throws(() => warm.approve(seed.id), /Stale approval/);
  warm.approve(actual.id);
  cold.approve(expected.id);
  assert.equal(complete(warm).actualEnd, complete(cold).actualEnd);
});

test("published catalog survives fresh WASM instances without trusting saved commands", async () => {
  const cold = await create(),
    first = cold.preview(visits);
  assert.equal(first.reusedWork, 0);
  for (const dwell of [1, 17, 480]) {
    const request = visits.map((v) => ({ ...v, dwell }));
    const expected = (await create()).preview(request);
    const fresh = await create(),
      before = fresh.pose();
    assert.equal(fresh.enablePublishedCatalog(), 81);
    assert.throws(() => fresh.approve(first.id), /Stale approval/);
    const actual = fresh.preview(request);
    assert.equal(actual.reusedWork, expected.work);
    assert.equal(actual.reusedVisits, 3);
    assert.equal(actual.end, expected.end);
    assert.deepEqual(actual.points, expected.points);
    assert.deepEqual(actual.arrivals, expected.arrivals);
    assert.deepEqual(fresh.pose(), before);
    assert.deepEqual(fresh.history(), []);
    assert.equal(fresh.enablePublishedCatalog(), 0);
    fresh.approve(actual.id);
    assert.equal(fresh.enablePublishedCatalog(), 0);
    assert.equal(complete(fresh).actualEnd, expected.end);
    const again = await create();
    assert.equal(again.enablePublishedCatalog(), 81);
    again.restore(fresh.serialize());
    assert.deepEqual(again.pose(), fresh.pose());
  }
});
