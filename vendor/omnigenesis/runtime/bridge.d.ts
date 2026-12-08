import type { AtlasAssets, AtlasWorld, Camera, Vec3 } from "../../../src/lib/atlas/assets";
import type * as THREE from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";
export interface Resident {
  id: number;
  kind: string;
  name: string;
  pos: Vec3;
  state: string;
  goal: string | null;
  look?: number;
  parts?: number[][];
  log?: [number, string, string][];
}
export interface ResidentSnapshot {
  tick: number;
  agents: Resident[];
  time: Record<string, unknown>;
  weather: Record<string, unknown>;
  village: { population: number; wood: number; food: number };
  plants: unknown[];
  builds: unknown[];
  events: unknown[];
}
export interface WorldPackage {
  world: AtlasWorld;
  worldText: string;
  gridBytes: ArrayBuffer;
  grid: { walkable(x: number, z: number): boolean; h(x: number, z: number): number };
  meshes: unknown[];
  nodes: unknown[];
}
export interface ResidentSim {
  componentStats?(): {pathsFresh:number;pathsReused:number};
  kind: "wasm";
  tick(n: number): void;
  tickCount(): number;
  snapshot(): ResidentSnapshot;
  hash(): string;
  save(): Uint8Array;
  restore(bytes: Uint8Array): boolean;
  command(obj: unknown): { ok: boolean; code: number };
}
export function decodeVerifiedPackage(
  input: Pick<AtlasAssets, "worldText" | "gridBytes" | "glbBytes">,
  base?: string,
  onProgress?: (n: number) => void,
): Promise<WorldPackage>;
export function createWasmSim(
  pkg: WorldPackage,
  opts: { verifiedBytes: ArrayBuffer; seed: number },
): Promise<ResidentSim>;
export class Stage {
  constructor(canvas: HTMLCanvasElement, pkg: WorldPackage);
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  renderer: THREE.WebGLRenderer;
  post: { dispose(): void };
  world: {
    root: THREE.Group;
    stats: { instances: number; batches: number; uniqueMeshes: number };
    updateDynamic(s: ResidentSnapshot): void;
    updatePuppets(a: Resident[], lookOf: (a: Resident) => number): void;
    libraryDrawCount(): number;
  };
  setTier(t: "low" | "medium" | "high"): void;
  resize(): void;
  setView(view: Pick<Camera, "eye" | "target" | "fov">): void;
  applyEnv(s: ResidentSnapshot, time: number): void;
  render(time: number, opts?: { forceLod?: boolean }): void;
}
