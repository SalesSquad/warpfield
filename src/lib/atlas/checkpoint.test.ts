import assert from "node:assert/strict";
import { test } from "node:test";
import { AtlasCheckpoint } from "./checkpoint.ts";
class Memory {
  data = new Map<string, string>();
  writes: [string, string][] = [];
  failAt = Infinity;
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (this.writes.length === this.failAt) throw Error("Injected quota failure");
    this.writes.push([key, value]);
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}
const key = "test-world";
let serial = 0;
const open = (m: Memory) => new AtlasCheckpoint(m, key, () => "part-" + ++serial);
function sample(n: number, tick = 100) {
  return JSON.stringify({
    schema: "warpfield.atlas.history/v1",
    packageId: "p",
    flightSha256: "f",
    receipts: Array.from({ length: n }, (_, i) => ({
      id: i,
      visits: [{ id: "barn", dwell: 3 }],
      evidence: "a".repeat(300),
    })),
    residentTimeline: {
      schema: "warpfield.atlas.resident-replay/v1",
      packageId: "p",
      residentSha256: "r",
      baseFlights: 0,
      tick,
      hash: "0123456789abcdef",
      events: Array.from({ length: n * 3 }, (_, i) => ({
        kind: "call",
        tick: i,
        agent: i + 1,
        poiId: "barn",
        before: "a".repeat(16),
        after: "b".repeat(16),
      })),
    },
  });
}
test("checkpoint migrates legacy, reuses parts and publishes only a small manifest on idle changes", () => {
  const m = new Memory();
  m.setItem(key, sample(12));
  const a = open(m);
  assert.equal(a.load(), sample(12));
  assert.deepEqual(a.save(sample(12)), { newParts: 48, reusedParts: 0, rootWritten: true });
  assert.equal(open(m).load(), sample(12));
  m.writes = [];
  assert.deepEqual(a.save(sample(12, 101)), { newParts: 0, reusedParts: 48, rootWritten: true });
  assert.equal(m.writes.length, 1);
  assert.ok(m.writes[0][1].length < sample(12, 101).length / 2);
  assert.deepEqual(a.save(sample(12, 101)), { newParts: 0, reusedParts: 48, rootWritten: false });
  assert.equal(m.writes.length, 1);
  assert.deepEqual(a.save(sample(13, 102)), { newParts: 4, reusedParts: 48, rootWritten: true });
  assert.equal(open(m).load(), sample(13, 102));
});
test("every injected part or manifest failure preserves previous committed state and permits exact retry", () => {
  for (let fail = 0; fail < 5; fail++) {
    const m = new Memory(),
      a = open(m);
    a.save(sample(1));
    const before = [...m.data];
    m.writes = [];
    m.failAt = fail;
    assert.throws(() => a.save(sample(2)), /quota/);
    assert.deepEqual([...m.data], before);
    assert.equal(open(m).load(), sample(1));
    m.failAt = Infinity;
    a.save(sample(2));
    assert.equal(open(m).load(), sample(2));
  }
});
test("stale writer, changed or truncated history and missing parts fail closed", () => {
  const m = new Memory(),
    a = open(m);
  a.save(sample(2));
  const stale = open(m);
  stale.load();
  a.save(sample(3));
  assert.throws(() => stale.save(sample(3)), /another session/);
  const old = m.getItem(key);
  assert.throws(() => a.save(sample(1)), /truncated/);
  const changed = JSON.parse(sample(3));
  changed.receipts[0].id = 999;
  assert.throws(() => a.save(JSON.stringify(changed)), /history changed/);
  assert.equal(m.getItem(key), old);
  const root = JSON.parse(old!);
  const part = "warpfield.atlas.parts.v2." + key + "." + root.receipts[0];
  m.removeItem(part);
  assert.throws(() => open(m).load(), /Missing checkpoint part/);
  assert.throws(() => a.save(sample(3)), /history changed/);
});
test("discard clears manifest and known immutable records", () => {
  const m = new Memory(),
    a = open(m);
  a.save(sample(3));
  const b = open(m);
  assert.equal(b.load(), sample(3));
  b.discard();
  assert.equal(open(m).load(), null);
  assert.equal(m.data.size, 0);
});
