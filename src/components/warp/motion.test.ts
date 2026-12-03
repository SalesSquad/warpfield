import test from "node:test";
import assert from "node:assert/strict";
import { flightVisuals, type FlightVisuals } from "./motion.ts";

test("Calm bounds optical effects without changing normal mode", () => {
  const visual = {} as FlightVisuals;
  for (const speed of [0, 0.5, 1]) {
    for (const boost of [0, 0.04, 0.5, 1]) {
      for (const steer of [-1, 0, 1]) {
        flightVisuals(true, speed, boost, steer, visual);
        assert.ok(visual.trail <= 0.020);
        assert.equal(visual.fovKick, 0);
        assert.equal(visual.bank, 0);
        assert.equal(visual.shake, 0);
        assert.equal(visual.shaderBoost, boost * 0.15);
        flightVisuals(false, speed, boost, steer, visual);
        assert.equal(visual.trail, 0.026 + speed * 0.030 + boost * 0.072);
        assert.equal(visual.fovKick, boost * 14);
        assert.equal(visual.bank, -steer * (0.28 + boost * 0.1));
        assert.equal(visual.shake, boost > 0.04 ? boost * 0.01 : 0);
        assert.equal(visual.shaderBoost, boost);
      }
    }
  }
});
