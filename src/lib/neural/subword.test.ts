import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { SubwordPlanner, subwordIds } from "./subword.ts";
import { AtomPlanner } from "../../../neural/v5/atom_runtime.mjs";
const read = (path: string) => readFileSync(new URL(path, import.meta.url));
const buffer = (path: string) => {
  const b = read(path);
  return Uint8Array.from(b).buffer;
};
test("compact own-weight models match Python typed fixture predictions", () => {
  for (const [name, path] of [
    ["random", "./v6-random.bin"],
    ["active", "../../../neural/v6/artifacts/active.bin"],
  ]) {
    const m = new SubwordPlanner(buffer(path));
    const f = JSON.parse(read("../../../neural/v6/evidence/" + name + "-fixture.json").toString());
    for (let i = 0; i < f.rows.length; i++)
      assert.deepEqual(m.predict(f.rows[i].prompt).actions, f.predictions[i], name + " row " + i);
  }
  assert.throws(() => new SubwordPlanner(new ArrayBuffer(16)));
  assert.ok(subwordIds("Ääni vänster").every((x) => x >= 0 && x < 32768));
});
test("shared composer still matches V5.1 artifact", () => {
  const a = new AtomPlanner(
    JSON.parse(read("../../../neural/v5/artifacts/distilled-atom.json").toString()),
  );
  const f = JSON.parse(read("../../../neural/v5/evidence/distilled-fixture.json").toString());
  for (let i = 0; i < f.rows.length; i++)
    assert.deepEqual(a.predict(f.rows[i].prompt).actions, f.predictions[i]);
});
