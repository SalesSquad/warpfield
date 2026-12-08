import assert from "node:assert/strict";
import { test } from "node:test";
import { PlanLibrary, PLAN_LIBRARY_KEY } from "./plan-library.ts";
import { atlasPin } from "./pin.ts";
function storage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
  };
}
test("durable requests reopen, deduplicate, evict and delete without execution authority", () => {
  const s = storage(),
    a = new PlanLibrary(s);
  for (let i = 1; i <= 20; i++) a.remember([{ id: "school", dwell: i }]);
  const b = new PlanLibrary(s);
  assert.equal(b.list().length, 16);
  assert.equal(b.list()[0][0].dwell, 20);
  assert.equal(b.list().at(-1)?.[0].dwell, 5);
  b.remember([{ id: "school", dwell: 10 }]);
  assert.equal(b.list().length, 16);
  assert.equal(b.list()[0][0].dwell, 10);
  b.forget([{ id: "school", dwell: 10 }]);
  assert.equal(b.list().length, 15);
  const raw = JSON.parse(s.getItem(PLAN_LIBRARY_KEY)!);
  assert.deepEqual(Object.keys(raw).sort(), ["packageId", "plans", "schema"]);
  assert.deepEqual(Object.keys(raw.plans[0][0]).sort(), ["dwell", "id"]);
  assert.deepEqual(b.clear(), []);
  assert.deepEqual(new PlanLibrary(s).list(), []);
});
test("reject hostile, oversized, foreign and malformed persisted plans; clear recovers", () => {
  const s = storage(),
    a = new PlanLibrary(s);
  const valid = {
    schema: "warpfield.atlas.plans/v1",
    packageId: atlasPin.packageId,
    plans: [[{ id: "school", dwell: 3 }]],
  };
  for (const value of [
    { ...valid, packageId: "foreign" },
    { ...valid, approved: true },
    { ...valid, plans: [[{ id: "school", dwell: 3, command_id: 1 }]] },
    { ...valid, plans: [[{ id: "unknown", dwell: 3 }]] },
    { ...valid, plans: [[{ id: "school", dwell: 481 }]] },
    { ...valid, plans: Array(17).fill(valid.plans[0]) },
    { ...valid, plans: [valid.plans[0], valid.plans[0]] },
    { ...valid, plans: [Array(13).fill(valid.plans[0][0])] },
    { ...valid, plans: [[]] },
    null,
  ]) {
    s.setItem(PLAN_LIBRARY_KEY, JSON.stringify(value));
    assert.throws(() => a.list());
  }
  s.setItem(PLAN_LIBRARY_KEY, "x".repeat(32769));
  assert.throws(() => a.list(), /budget/);
  assert.deepEqual(a.clear(), []);
  assert.throws(() => a.remember([{ id: "school", dwell: 0 }]));
});
test("storage failure does not report a persisted itinerary", () => {
  const s = {
    getItem: () => null,
    setItem: () => {
      throw Error("quota");
    },
  };
  assert.throws(() => new PlanLibrary(s).remember([{ id: "school", dwell: 3 }]), /quota/);
  const ignored = { getItem: () => null, setItem: () => {} };
  assert.throws(
    () => new PlanLibrary(ignored).remember([{ id: "school", dwell: 3 }]),
    /write failed/,
  );
});
