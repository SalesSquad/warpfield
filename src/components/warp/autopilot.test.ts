import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AutopilotController } from "./autopilot.ts";

describe("AutopilotController", () => {
  it("completes at the requested deadline", async () => {
    const autopilot = new AutopilotController();
    const handle = autopilot.schedule(0.6, -0.2, 4, 10);
    assert.deepEqual(autopilot.sample(13.9), {
      id: handle.id,
      x: 0.6,
      y: -0.2,
    });
    assert.equal(autopilot.sample(14), null);
    const receipt = await handle.done;
    assert.equal(receipt.status, "completed");
    assert.equal(receipt.endedAtSeconds, 14);
    assert.deepEqual(autopilot.receipt(handle.id), receipt);
  });

  it("reports when a pilot interrupts the motion", async () => {
    const autopilot = new AutopilotController();
    const handle = autopilot.schedule(1, 0, 6, 2);
    const interrupted = autopilot.interrupt(3.5);
    assert.equal(interrupted?.status, "interrupted");
    assert.equal(autopilot.sample(4), null);
    assert.deepEqual(await handle.done, interrupted);
  });

  it("supersedes an older command without leaving its promise pending", async () => {
    const autopilot = new AutopilotController();
    const first = autopilot.schedule(1, 0, 8, 0);
    const second = autopilot.schedule(-1, 0.5, 2, 1);
    assert.equal((await first.done).status, "superseded");
    assert.equal(autopilot.current()?.id, second.id);
    autopilot.sample(3);
    assert.equal((await second.done).status, "completed");
  });

  it("distinguishes explicit release from engine disposal", async () => {
    const autopilot = new AutopilotController();
    const released = autopilot.schedule(0.2, 0.4, 5, 0);
    assert.equal(autopilot.release(1)?.status, "released");
    assert.equal((await released.done).status, "released");

    const disposed = autopilot.schedule(0.2, 0.4, 5, 2);
    assert.equal(autopilot.dispose(2.5)?.status, "disposed");
    assert.equal((await disposed.done).status, "disposed");
  });

  it("clamps hostile inputs and keeps bounded receipt history", async () => {
    const autopilot = new AutopilotController(2);
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const handle = autopilot.schedule(99, -99, 99, index);
      ids.push(handle.id);
      const current = autopilot.current();
      assert.equal(current?.x, 1);
      assert.equal(current?.y, -1);
      assert.equal(current?.durationSeconds, 30);
      autopilot.release(index + 0.5);
      await handle.done;
    }
    assert.equal(autopilot.receipt(ids[0] ?? ""), null);
    assert.ok(autopilot.receipt(ids[1] ?? ""));
    assert.ok(autopilot.receipt(ids[2] ?? ""));
  });
});

it("fixed-tick completion and receipt ownership are authoritative", async () => {
  let tick = 1;
  const controller = new AutopilotController(64, () => ({
    protocol: "warpfield.authority.v2",
    tick,
    digest: String(tick),
    position: [tick, 0, 0],
    velocity: [1, 0, 0],
    heading: 0,
    pitch: 0,
    boost: false,
  }));
  const scheduled = controller.schedule(0.5, 0, 0.2, 0);
  scheduled.receipt.authority!.startTick = 999;
  tick = 12;
  assert.ok(controller.sample(0.9));
  tick = 13;
  assert.equal(controller.sample(0.2), null);
  const completed = await scheduled.done;
  assert.equal(completed.authority?.startTick, 1);
  assert.equal(completed.authority?.endTick, 13);
  assert.deepEqual(completed.authority?.endPosition, [13, 0, 0]);
  completed.authority!.endPosition![0] = 999;
  assert.deepEqual(controller.receipt(scheduled.id)?.authority?.endPosition, [13, 0, 0]);
});
