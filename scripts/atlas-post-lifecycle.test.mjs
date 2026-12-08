import assert from "node:assert/strict";
import { test } from "node:test";
import { Post } from "../vendor/omnigenesis/runtime/render/post.js";

test("post targets dispose exactly once across tier switches, resize and repeated cleanup", () => {
  const post = new Post({});
  const track = () => {
    const targets = post.targets;
    const resources = [
      targets.hdr,
      targets.half,
      targets.dof,
      ...targets.bloom,
      ...targets.bloomUp,
    ];
    const seen = new Map(resources.map((target) => [target, 0]));
    for (const target of resources) {
      target.addEventListener("dispose", () => seen.set(target, seen.get(target) + 1));
    }
    return () =>
      assert.deepEqual(
        [...seen.values()],
        resources.map(() => 1),
      );
  };
  post.ensure(64, 48);
  const initial = track();
  post.configure("low");
  initial();
  assert.equal(post.targets, null);
  post.ensure(64, 48);
  const low = track();
  post.ensure(96, 64);
  low();
  assert.equal(post.targets.w, 96);
  const resized = track();
  post.dispose();
  post.dispose();
  resized();
  assert.equal(post.targets, null);
});
