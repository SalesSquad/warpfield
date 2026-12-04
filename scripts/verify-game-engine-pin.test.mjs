import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { verifySourcePin } from "./verify-game-engine-pin.mjs";

const root = new URL("../vendor/game-engine/", import.meta.url);
const pin = JSON.parse(readFileSync(new URL("SOURCE-PIN.json", root), "utf8"));
const readBytes = (path) => readFileSync(new URL(path, root));

test("the five exact vendored Git blobs match the source pin", () => {
  assert.deepEqual(verifySourcePin(pin, readBytes), {
    repository: "SalesSquad/game-engine",
    source_commit: pin.source_commit,
    files: 5,
  });
});

test("one changed byte or a wrong digest cannot pass", () => {
  assert.throws(() => verifySourcePin(pin, (path) => {
    const b = Buffer.from(readBytes(path));
    b[0] ^= 1;
    return b;
  }), /source pin mismatch/);
  const updated = structuredClone(pin);
  updated.files[0].git_blob_sha1 = "0".repeat(40);
  assert.throws(() => verifySourcePin(updated, readBytes), /source pin mismatch/);
});

test("missing and duplicate members fail before reading sources", () => {
  const dontRead = () => assert.fail("invalid manifest attempted a read");
  const missing = structuredClone(pin);
  missing.files.pop();
  assert.throws(() => verifySourcePin(missing, dontRead), /Invalid Game Engine source pin/);
  const duplicate = structuredClone(pin);
  duplicate.files[1] = duplicate.files[0];
  assert.throws(() => verifySourcePin(duplicate, dontRead), /duplicate Game Engine source pin member/);
});

test("nonmember and malformed pins fail before reading sources", () => {
  const dontRead = () => assert.fail("invalid manifest attempted a read");
  const other = structuredClone(pin);
  other.files[0].path = "crates/unrelated/src/lib.rs";
  assert.throws(() => verifySourcePin(other, dontRead), /source pin member/);
  for (const change of [{ repository: "Other/engine" }, { schema: "" }, { source_commit: "main" },
    { verified_against_main: 42 }, { files: {} }]) {
    assert.throws(() => verifySourcePin({ ...pin, ...change }, dontRead), /Invalid Game Engine source pin/);
  }
  other.files[0] = { ...pin.files[0], git_blob_sha1: "not-an-object-id" };
  assert.throws(() => verifySourcePin(other, dontRead), /source pin member/);
});
