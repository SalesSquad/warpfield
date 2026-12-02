import { atlasPin as pin } from "./pin.ts";
import { residentPin } from "./resident-pin.ts";
import wasmUrl from "../authority/warp_core.wasm?url";
import { previewPathPrefix } from "../preview-path-prefix";
export type Vec3 = [number, number, number];
export type Poi = { id: string; kind: string; pos: Vec3; region: number; node: string };
export type Camera = { name: string; eye: Vec3; target: Vec3; fov: number };
export type Destination = { id: string; label: string; position: Vec3; poi: Poi };
export type AtlasWorld = {
  schema: string;
  id: string;
  name: string;
  seed: number;
  package: { id: string; files: Record<string, { sha256: string; bytes: number }> };
  bounds: { min: Vec3; max: Vec3 };
  pois: Poi[];
  cameras: Camera[];
  grid: { n: number; origin: [number, number]; cell: number };
  stats: { instances: number; coarse: number };
};
export type AtlasAssets = {
  world: AtlasWorld;
  worldText: string;
  gridBytes: ArrayBuffer;
  glbBytes: ArrayBuffer;
  pack: ArrayBuffer;
  flightBytes: ArrayBuffer;
  residentBytes: ArrayBuffer | null;
  destinations: Destination[];
};

export const toMeters = (p: Vec3): Vec3 => p.map((v, i) => (v - pin.origin[i]) / 1024) as Vec3;
export async function sha256(b: ArrayBuffer): Promise<string> {
  if (!globalThis.crypto?.subtle)
    throw Error("Atlas requires HTTPS or loopback for SHA-256 verification");
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b)), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
}
async function verified(url: string, expected: string, max: number, signal: AbortSignal) {
  const res = await fetch(url, { signal, credentials: "same-origin", redirect: "error" });
  if (!res.ok) throw Error("Asset unavailable: " + url);
  const advertised = Number(res.headers.get("content-length"));
  if (advertised > max) throw Error("Asset exceeds bound");
  if (!res.body) throw Error("Missing asset body");
  const reader = res.body.getReader(),
    parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) throw Error("Asset exceeds bound");
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const p of parts) {
    bytes.set(p, offset);
    offset += p.length;
  }
  if ((await sha256(bytes.buffer)) !== expected) throw Error("Source hash mismatch: " + url);
  return bytes.buffer;
}
function noExternalGLB(bytes: ArrayBuffer) {
  const view = new DataView(bytes);
  if (
    view.byteLength < 20 ||
    view.getUint32(0, true) !== 0x46546c67 ||
    view.getUint32(4, true) !== 2 ||
    view.getUint32(8, true) !== view.byteLength ||
    view.getUint32(16, true) !== 0x4e4f534a
  )
    throw Error("Invalid GLB");
  const n = view.getUint32(12, true);
  if (n > view.byteLength - 20) throw Error("Invalid GLB JSON");
  const data = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, n)));
  if (
    [...(data.buffers ?? []), ...(data.images ?? [])].some(
      (x: { uri?: unknown }) => x.uri !== undefined,
    )
  )
    throw Error("External GLB resources are forbidden");
}
export async function loadAtlasAssets(
  signal: AbortSignal,
  progress: (s: string) => void,
): Promise<AtlasAssets> {
  const prefix = previewPathPrefix(location.hostname, location.pathname) ?? "";
  const base = prefix + "/living-atlas/";
  progress("Verifying world identity");
  const worldBytes = await verified(base + "world.json", pin.worldManifestSha256, 300000, signal);
  const worldText = new TextDecoder().decode(worldBytes),
    world = JSON.parse(worldText) as AtlasWorld;
  if (
    world.schema !== "omnigenesis.world/1" ||
    world.package.id !== pin.packageId ||
    world.id !== pin.programId ||
    world.pois.length !== pin.destinations.length
  )
    throw Error("World identity mismatch");
  const poiById = new Map(world.pois.map((p) => [p.id.toLowerCase().replaceAll("_", "-"), p]));
  const destinations = pin.destinations.map((d) => {
    const poi = poiById.get(d.id);
    if (!poi || poi.pos.length !== 3 || !poi.pos.every(Number.isFinite))
      throw Error("Invalid destination binding");
    const p = d.position as Vec3;
    const v = toMeters(p);
    if (
      Math.abs(v[0] - poi.pos[0]) > 1 / 1024 ||
      Math.abs(v[2] - poi.pos[2]) > 1 / 1024 ||
      Math.abs(v[1] - pin.altitude) > 1 / 1024
    )
      throw Error("Destination coordinate mismatch");
    return { ...d, position: p, poi };
  });
  progress("Loading original geometry and both Rust runtimes");
  const [glbBytes, gridBytes, pack, flightBytes, residentBytes] = await Promise.all([
    verified(base + "world.glb", pin.geometrySha256, 9_000_000, signal),
    verified(base + "grid.bin", pin.gridSha256, 2_000_000, signal),
    verified(base + "world.wfa", pin.packSha256, 40_000, signal),
    verified(wasmUrl, pin.flightSha256, 500_000, signal),
    residentPin
      ? verified(base + "og_sim.wasm", residentPin.sha256, 8_000_000, signal)
      : Promise.resolve(null),
  ]);
  noExternalGLB(glbBytes);
  const g = new DataView(gridBytes);
  if (
    g.getUint32(0, false) !== 0x4f474752 ||
    g.getUint32(4, true) !== 1 ||
    g.getUint32(8, true) !== world.grid.n ||
    gridBytes.byteLength !== 24 + 7 * world.grid.n ** 2
  )
    throw Error("Invalid grid");
  return { world, worldText, gridBytes, glbBytes, pack, flightBytes, residentBytes, destinations };
}
