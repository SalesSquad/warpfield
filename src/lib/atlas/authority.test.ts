import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { AtlasFlight } from "./authority.ts";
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
