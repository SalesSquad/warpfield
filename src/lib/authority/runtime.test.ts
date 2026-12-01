import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FlightAuthority } from "./runtime.ts";
const bytes = readFileSync(new URL("./warp_core.wasm", import.meta.url));
test("real wasm replays 3600 fixed inputs with identical independent instances", async () => {
  const run = async () => {
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const abi = instance.exports as unknown as {
      wf_init(): number;
      wf_step(a: number, b: number, c: number, d: number): number;
      wf_get(n: number): bigint;
    };
    assert.equal(abi.wf_init(), 1);
    for (let n = 0; n < 3600; n++)
      assert.equal(
        abi.wf_step((n % 93) - 46, (n % 51) - 25, 1000 + (n % 300), Number(n % 3 === 0)),
        1,
      );
    const digest = abi.wf_get(10);
    assert.equal(abi.wf_get(0), 3601n);
    assert.equal(abi.wf_step(4097, 0, 1, 0), 0);
    assert.equal(abi.wf_get(10), digest);
    return BigInt.asUintN(64, digest).toString(16).padStart(16, "0");
  };
  assert.equal(await run(), "44f22b604faaa663");
  assert.equal(await run(), "44f22b604faaa663");
});
test("browser authority applies only valid bounded commands and exposes pose", async () => {
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const f = new FlightAuthority(instance);
  const before = f.pose();
  const after = f.step(0.01, 0.005, 100, true);
  assert.equal(after.tick, before.tick + 1);
  assert.notEqual(after.digest, before.digest);
  assert.ok(after.position.some((v) => v !== 0));
  assert.equal(after.boost, true);
  assert.throws(() => f.step(Infinity, 0, 1, false));
  assert.deepEqual(f.pose(), after);
});
