// World package loader (docs/SPEC.md section 1): world/world.json, world/world.glb, world/grid.bin.
// Relative URLs only. Geometry comes through three's GLTFLoader parser (meshopt decoder registered for
// compressed packages); node hierarchy, extras.og and instancing are read from the glTF JSON directly.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { parseGrid } from './sim/stub.js';

// Some static hosts serve only text and code types. The publish step then ships binaries as base64
// text beside the original name (`world.glb.b64.txt`); this loader takes either.
async function fetchBytes(url, onProgress, guess = 0) {
  let res = await fetch(url);
  if (!res.ok) {
    // `name.b64.txt`, or parts `name.b64.0.txt`, `name.b64.1.txt`, ... when a host caps file sizes.
    const one = await fetch(url + '.b64.txt');
    let text = '';
    if (one.ok) text = await readAll(one, onProgress, guess * 1.34);
    else {
      for (let i = 0; ; i++) {
        const part = await fetch(`${url}.b64.${i}.txt`);
        if (!part.ok) { if (i === 0) throw new Error(`${url}: HTTP ${res.status}`); break; }
        const done = text.length;
        text += await readAll(part, onProgress && ((f, got) => onProgress(Math.min(1, (done + got) / (guess * 1.34 || 1)), done + got, guess * 1.34)), 0);
      }
    }
    return b64ToBuffer(text.replace(/\s+/g, ''));
  }
  // hosts that compress on the fly omit content-length; fall back to a size guess so the bar still moves
  const total = Number(res.headers.get('content-length')) || guess;
  if (!res.body || !onProgress) return res.arrayBuffer();
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    if (total) onProgress(Math.min(1, got / total), got, total);
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.buffer;
}

async function readAll(res, onProgress, guess) {
  const buf = await streamBytes(res, onProgress, guess);
  return new TextDecoder().decode(buf);
}

function b64ToBuffer(text) {
  const out = new Uint8Array(Math.floor(text.length * 3 / 4) - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0));
  const CH = 1 << 20; // decode in 1 MB slices (multiple of 4) to keep atob strings small
  let o = 0;
  for (let i = 0; i < text.length; i += CH) {
    const bin = atob(text.slice(i, i + CH));
    for (let k = 0; k < bin.length; k++) out[o++] = bin.charCodeAt(k);
  }
  return out.buffer;
}

async function streamBytes(res, onProgress, guess) {
  const total = Number(res.headers.get('content-length')) || guess;
  if (!res.body || !onProgress) return res.arrayBuffer();
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    if (total) onProgress(Math.min(1, got / total), got, total);
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.buffer;
}

export async function loadPackage(base = 'world/', onProgress = () => {}) {
  const [worldText, gridBytes] = await Promise.all([
    fetch(base + 'world.json').then((r) => { if (!r.ok) throw new Error(`world.json: HTTP ${r.status}`); return r.text(); }),
    fetchBytes(base + 'grid.bin'),
  ]);
  const world = JSON.parse(worldText);
  if (world.schema !== 'omnigenesis.world/1') console.warn('[omni] unexpected world schema', world.schema);
  const glbBytes = await fetchBytes(base + 'world.glb', (f, got, total) => onProgress(0.1 + f * 0.7, `Loading the world… ${(got / 1e6).toFixed(1)} of ${(total / 1e6).toFixed(0)} MB`), 17e6);
  return decodeVerifiedPackage({worldText,gridBytes,glbBytes},base,onProgress);
}

// Warpfield: consume the exact bytes verified by its package loader.
export async function decodeVerifiedPackage({worldText,gridBytes,glbBytes},base='',onProgress=()=>{}) {
  const world = JSON.parse(worldText);
  if (world.schema !== 'omnigenesis.world/1') throw Error('world schema');
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.parseAsync(glbBytes, base);
  onProgress(0.85);
  const json = gltf.parser.json;
  // Geometry per glTF mesh index: [{ geometry, materialName }]
  const meshes = await Promise.all((json.meshes || []).map(async (m, i) => {
    const obj = await gltf.parser.getDependency('mesh', i);
    const prims = [];
    obj.traverse((o) => { if (o.isMesh) prims.push({ geometry: o.geometry, materialName: (o.material && o.material.name) || 'og_clay' }); });
    return { name: m.name || `mesh_${i}`, prims };
  }));
  // Flatten node hierarchy into world matrices; keep extras.og and parent chain names.
  const nodes = [];
  const visit = (ni, parentMatrix, path) => {
    const n = json.nodes[ni];
    const local = new THREE.Matrix4();
    if (n.matrix) local.fromArray(n.matrix);
    else local.compose(new THREE.Vector3().fromArray(n.translation || [0, 0, 0]), new THREE.Quaternion().fromArray(n.rotation || [0, 0, 0, 1]), new THREE.Vector3().fromArray(n.scale || [1, 1, 1]));
    const worldM = parentMatrix.clone().multiply(local);
    const og = (n.extras && n.extras.og) || {};
    const rec = { index: ni, name: n.name || '', mesh: n.mesh, matrix: worldM, local, og, path: [...path, n.name || ''] };
    nodes.push(rec);
    for (const c of n.children || []) visit(c, worldM, rec.path);
  };
  const scene = json.scenes[json.scene || 0];
  for (const ni of scene.nodes) visit(ni, new THREE.Matrix4(), []);
  const grid = parseGrid(gridBytes);
  onProgress(1);
  return { world, worldText, gridBytes, grid, meshes, nodes, json };
}
