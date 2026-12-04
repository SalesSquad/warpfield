import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SOURCE = "SalesSquad/game-engine";
const SCHEMA = "warpfield.vendored-source-pin.v1";
const GIT_ID = /^[0-9a-f]{40}$/;
const REQUIRED = new Set([
  "crates/sim/Cargo.toml",
  "crates/sim/src/lib.rs",
  "crates/world-core/Cargo.toml",
  "crates/world-core/src/lib.rs",
  "crates/world-core/tests/contracts.rs",
]);

function gitBlobId(bytes) {
  return createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

export function verifySourcePin(pin, readBytes) {
  if (
    pin?.schema !== SCHEMA ||
    pin.repository !== SOURCE ||
    typeof pin.source_commit !== "string" ||
    !GIT_ID.test(pin.source_commit) ||
    typeof pin.verified_against_main !== "string" ||
    !GIT_ID.test(pin.verified_against_main) ||
    !Array.isArray(pin.files) ||
    pin.files.length !== REQUIRED.size
  ) {
    throw new Error("Invalid Game Engine source pin");
  }

  const paths = new Set();
  for (const entry of pin.files) {
    const path = entry?.path;
    if (
      !REQUIRED.has(path) ||
      paths.has(path) ||
      typeof entry.git_blob_sha1 !== "string" ||
      !GIT_ID.test(entry.git_blob_sha1)
    ) {
      throw new Error("Invalid or duplicate Game Engine source pin member");
    }
    paths.add(path);
  }

  for (const { path, git_blob_sha1: expected } of pin.files) {
    const bytes = readBytes(path);
    if (!Buffer.isBuffer(bytes) || gitBlobId(bytes) !== expected) {
      throw new Error(`Game Engine source pin mismatch: ${path}`);
    }
  }

  return { repository: SOURCE, source_commit: pin.source_commit, files: paths.size };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const root = new URL("../vendor/game-engine/", import.meta.url);
    const pin = JSON.parse(readFileSync(new URL("SOURCE-PIN.json", root), "utf8"));
    const receipt = verifySourcePin(pin, (path) => readFileSync(new URL(path, root)));
    console.log(JSON.stringify(receipt));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
