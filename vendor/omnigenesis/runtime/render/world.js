// Scene assembly from the world package (real og-world layout):
//   roots `terrain` and `water` -> plain meshes;
//   684 instance nodes sharing ~125 prototype meshes -> per-prototype LOD batches (near mesh + the
//     `lod/<mesh>/far` library mesh), re-bucketed a few times per second by projected size, with
//     per-instance frustum culling;
//   hidden library roots `puppets`, `protos`, `lods` are never drawn directly: protos feed the dynamic
//     objects the simulation creates (world.json `dynamic`), puppets feed per-agent rigid parts
//     (`puppet/<kind>@<look>/<part>`, look 0 = `puppet/<kind>/<part>`).
import * as THREE from 'three';
import { makeMaterial, makeFarDepthMaterial, makePuppetDepthMaterial } from './materials.js';

export const LIBRARY_ROOTS = new Set(['puppets', 'protos', 'lods']);
const DEFAULT_PARTS = {
  villager: ['torso', 'head', 'thigh_l', 'shin_l', 'foot_l', 'thigh_r', 'shin_r', 'foot_r', 'upper_l', 'fore_l', 'upper_r', 'fore_r'],
  fox: ['body', 'head', 'tail', 'fl_upper', 'fl_lower', 'fr_upper', 'fr_lower', 'bl_upper', 'bl_lower', 'br_upper', 'br_lower'],
  bird: ['body', 'wing_l', 'wing_r'],
  bot: ['body', 'head'],
};

const matCache = new Map();
function mat(name, opts) {
  const k = `${name}|${!!opts.instanced}|${!!opts.sway}`;
  if (!matCache.has(k)) matCache.set(k, makeMaterial(name, opts));
  return matCache.get(k);
}
function shareGeometry(src) {
  const g = new THREE.BufferGeometry();
  for (const k of Object.keys(src.attributes)) g.setAttribute(k, src.attributes[k]);
  if (src.index) g.setIndex(src.index);
  const n = g.attributes.position.count;
  if (!g.attributes._og_aux) g.setAttribute('_og_aux', new THREE.Float32BufferAttribute(new Float32Array(n * 2).fill(0.85).map((v, i) => (i % 2 ? 0 : v)), 2));
  if (!g.attributes.color) g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(n * 3).fill(0.7), 3));
  if (!src.boundingSphere) src.computeBoundingSphere();
  if (!src.boundingBox) src.computeBoundingBox();
  g.boundingBox = src.boundingBox; g.boundingSphere = src.boundingSphere;
  return g;
}
function primsBounds(prims) {
  const box = new THREE.Box3();
  for (const p of prims) { if (!p.geometry.boundingBox) p.geometry.computeBoundingBox(); box.union(p.geometry.boundingBox); }
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  let tris = 0;
  for (const p of prims) tris += (p.geometry.index ? p.geometry.index.count : p.geometry.attributes.position.count) / 3;
  return { box, sphere, tris };
}

// InstancedMeshes (one per primitive) sharing one instance matrix and per-instance attributes.
class InstSet {
  constructor(prims, capacity, { sway = 0, castShadow = true, name = '' } = {}) {
    this.capacity = capacity;
    this.meshes = [];
    this.matrix = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 16), 16);
    this.matrix.setUsage(THREE.DynamicDrawUsage);
    this.sway = new THREE.InstancedBufferAttribute(new Float32Array(capacity).fill(sway), 1);
    this.phase = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
    this.glow = new THREE.InstancedBufferAttribute(new Float32Array(capacity).fill(1), 1);
    for (let i = 0; i < capacity; i++) this.phase.array[i] = (i * 2.399) % 6.283;
    this.tris = 0;
    for (const p of prims) {
      const g = shareGeometry(p.geometry);
      g.setAttribute('aSway', this.sway); g.setAttribute('aPhase', this.phase); g.setAttribute('aGlow', this.glow);
      const m = new THREE.InstancedMesh(g, mat(p.materialName, { instanced: true, sway: sway > 0 && /foliage/.test(p.materialName) }), capacity);
      m.instanceMatrix = this.matrix;
      m.count = 0; m.visible = false;
      m.frustumCulled = false; // culled per instance by the batch
      m.castShadow = castShadow && p.materialName !== 'og_water';
      m.receiveShadow = true;
      m.name = name;
      this.meshes.push(m);
      this.tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
    }
    this.count = 0;
  }
  setCount(n) { this.count = Math.min(n, this.capacity); for (const m of this.meshes) { m.count = this.count; m.visible = this.count > 0; } }
  setMatrix(i, m4) { m4.toArray(this.matrix.array, i * 16); }
  copyMatrix(i, src, j) { this.matrix.array.set(src.subarray(j * 16, j * 16 + 16), i * 16); }
  commit() { this.matrix.needsUpdate = true; this.sway.needsUpdate = true; this.phase.needsUpdate = true; this.glow.needsUpdate = true; }
  addTo(parent) { for (const m of this.meshes) parent.add(m); }
  setCast(on) { for (const m of this.meshes) m.castShadow = on && m.material.name !== 'og_water'; }
}

// A prototype drawn at two levels of detail. Items (world matrices) are bucketed into the near or
// far set by projected size; items outside the (slightly enlarged) view frustum are dropped.
const _v = new THREE.Vector3(), _s = new THREE.Sphere(), _m = new THREE.Matrix4();
export class LodBatch {
  constructor(near, far, capacity, { sway = 0, name = '', farLayer = null } = {}) {
    this.name = name;
    this.farLayer = far ? farLayer : null;
    this.capacity = capacity;
    this.nearB = primsBounds(near);
    this.farB = far ? primsBounds(far) : null;
    this.farTris = this.farB ? this.farB.tris : 0;
    this.near = new InstSet(near, capacity, { sway, name });
    this.far = far && !this.farLayer ? new InstSet(far, capacity, { sway, name: `${name}@far` }) : null;
    this.farPrims = far;
    this.hasFar = !!far;
    this.gBase = this.farLayer ? this.farLayer.reserve(capacity) : 0;
    this.mats = new Float32Array(capacity * 16);
    this.sway = new Float32Array(capacity).fill(sway);
    this.glow = new Float32Array(capacity).fill(1);
    this.ids = new Array(capacity);
    this.centers = new Float32Array(capacity * 3);
    this.radii = new Float32Array(capacity);
    this.level = new Uint8Array(capacity); // 0 near, 1 far (hysteresis memory)
    this.count = 0;
    this.drawn = { near: 0, far: 0 };
  }
  addTo(parent) { this.near.addTo(parent); if (this.far) this.far.addTo(parent); }
  setItem(i, m4, { sway, id, glow = 1 } = {}) {
    m4.toArray(this.mats, i * 16);
    if (sway !== undefined) this.sway[i] = sway;
    this.glow[i] = glow;
    this.ids[i] = id;
    _s.copy(this.nearB.sphere).applyMatrix4(m4);
    this.centers[i * 3] = _s.center.x; this.centers[i * 3 + 1] = _s.center.y; this.centers[i * 3 + 2] = _s.center.z;
    this.radii[i] = _s.radius;
  }
  setCount(n) { this.count = Math.min(n, this.capacity); }
  // frustum: THREE.Frustum; eye: Vector3; pxPerUnit: drawing-buffer px per world unit at distance 1;
  // nearPx: projected diameter above which the near mesh is used; margin: world-space culling slack.
  bucket(frustum, eye, pxPerUnit, nearPx, margin) {
    let nn = 0, nf = 0;
    const N = this.near, F = this.far || this.near, L = this.farLayer;
    for (let i = 0; i < this.count; i++) {
      const cx = this.centers[i * 3], cy = this.centers[i * 3 + 1], cz = this.centers[i * 3 + 2], r = this.radii[i];
      const d = Math.max(0.5, Math.hypot(cx - eye.x, cy - eye.y, cz - eye.z) - r * 0.5);
      _s.center.set(cx, cy, cz); _s.radius = r + margin * d;
      if (!frustum.intersectsSphere(_s)) { if (L) L.set(this.gBase + i, false, 0); continue; }
      const px = (2 * r * pxPerUnit) / d;
      const wasFar = this.level[i] === 1;
      const useNear = !this.hasFar || (wasFar ? px > nearPx * 1.12 : px > nearPx * 0.88);
      this.level[i] = useNear ? 0 : 1;
      if (L) { L.set(this.gBase + i, !useNear, this.glow[i]); if (!useNear) { nf++; continue; } }
      if (useNear) { N.matrix.array.set(this.mats.subarray(i * 16, i * 16 + 16), nn * 16); N.sway.array[nn] = this.sway[i]; N.glow.array[nn] = this.glow[i]; N.phase.array[nn] = (i * 2.399) % 6.283; nn++; }
      else { F.matrix.array.set(this.mats.subarray(i * 16, i * 16 + 16), nf * 16); F.sway.array[nf] = this.sway[i]; F.glow.array[nf] = this.glow[i]; F.phase.array[nf] = (i * 2.399) % 6.283; nf++; }
    }
    if (this.far) { this.near.setCount(nn); this.far.setCount(nf); this.near.commit(); this.far.commit(); }
    else if (L) { this.near.setCount(nn); this.near.commit(); }
    else { this.near.setCount(nn + nf); this.near.commit(); }
    this.drawn.near = nn; this.drawn.far = nf;
    return (this.near.tris * nn) + (this.hasFar ? this.farTris * nf : 0);
  }
  // ray pick against each item's oriented mesh box; returns {i, t} or null
  pick(ray, maxT = Infinity) {
    let best = null;
    const inv = new THREE.Matrix4(), lr = new THREE.Ray(), hit = new THREE.Vector3();
    for (let i = 0; i < this.count; i++) {
      _s.center.set(this.centers[i * 3], this.centers[i * 3 + 1], this.centers[i * 3 + 2]); _s.radius = this.radii[i];
      if (!ray.intersectsSphere(_s)) continue;
      _m.fromArray(this.mats, i * 16); inv.copy(_m).invert();
      lr.copy(ray).applyMatrix4(inv);
      if (!lr.intersectBox(this.nearB.box, hit)) continue;
      hit.applyMatrix4(_m);
      const t = hit.distanceTo(ray.origin);
      if (t < maxT && (!best || t < best.t)) best = { i, t, point: hit.clone() };
    }
    return best;
  }
}


// The far level of every static instance merged, pre-transformed, into one mesh per material class
// (a handful of draws for the whole table). A tiny per-instance texture says which instances the far
// layer shows (r) and their glow (g); hidden instances are collapsed in the vertex shader.
export class FarLayer {
  constructor() { this.parts = new Map(); this.n = 0; this.meshes = []; }
  reserve(count) { const base = this.n; this.n += count; return base; }
  add(prims, m4, g, sway, phase) {
    const nm = new THREE.Matrix3().getNormalMatrix(m4), v = new THREE.Vector3();
    for (const p of prims) {
      const src = p.geometry, P = src.attributes.position, N = src.attributes.normal, C = src.attributes.color, A = src.attributes._og_aux;
      let bin = this.parts.get(p.materialName);
      if (!bin) this.parts.set(p.materialName, bin = { pos: [], nrm: [], col: [], aux: [], inst: [], ly: [], idx: [], v: 0 });
      const off = bin.v;
      for (let k = 0; k < P.count; k++) {
        v.set(P.getX(k), P.getY(k), P.getZ(k)); bin.ly.push(Math.max(0, v.y) * (sway > 0 ? 1 : 0));
        v.applyMatrix4(m4); bin.pos.push(v.x, v.y, v.z);
        if (N) { v.set(N.getX(k), N.getY(k), N.getZ(k)).applyMatrix3(nm).normalize(); bin.nrm.push(v.x, v.y, v.z); } else bin.nrm.push(0, 1, 0);
        if (C) bin.col.push(C.getX(k), C.getY(k), C.getZ(k)); else bin.col.push(0.7, 0.7, 0.7);
        if (A) bin.aux.push(A.getX(k), A.getY(k)); else bin.aux.push(0.85, 0);
        bin.inst.push(g, sway, phase);
      }
      if (src.index) { const I = src.index; for (let k = 0; k < I.count; k++) bin.idx.push(off + I.getX(k)); }
      else for (let k = 0; k < P.count; k++) bin.idx.push(off + k);
      bin.v += P.count;
    }
  }
  build(parent) {
    const W = 1024, H = Math.max(1, Math.ceil(this.n / W));
    this.data = new Uint8Array(W * H * 4);
    this.tex = new THREE.DataTexture(this.data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.tex.minFilter = this.tex.magFilter = THREE.NearestFilter; this.tex.needsUpdate = true;
    this.tris = 0;
    for (const [name, b] of this.parts) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nrm, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
      g.setAttribute('_og_aux', new THREE.Float32BufferAttribute(b.aux, 2));
      g.setAttribute('aFar', new THREE.Float32BufferAttribute(b.inst, 3));
      g.setAttribute('aLocalY', new THREE.Float32BufferAttribute(b.ly, 1));
      g.setIndex(b.v > 65535 ? new THREE.Uint32BufferAttribute(b.idx, 1) : new THREE.Uint16BufferAttribute(b.idx, 1));
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, makeMaterial(name, { far: true, farTex: this.tex }));
      m.customDepthMaterial = makeFarDepthMaterial(this.tex);
      m.castShadow = name !== 'og_water'; m.receiveShadow = true;
      m.name = `farlayer/${name}`;
      this.tris += b.idx.length / 3;
      parent.add(m); this.meshes.push(m);
    }
    this.parts = null;
  }
  set(g, visible, glow) { this.data[g * 4] = visible ? 255 : 0; this.data[g * 4 + 1] = Math.round(glow * 255); }
  commit() { if (this.tex) this.tex.needsUpdate = true; }
  setCast(on) { for (const m of this.meshes) m.castShadow = on && !/water/.test(m.name); }
}

export class WorldView {
  constructor(pkg) {
    this.pkg = pkg;
    this.root = new THREE.Group();
    this.root.name = 'world';
    const { json, nodes, meshes } = pkg;
    this.meshByName = new Map(json.meshes.map((m, i) => [m.name, i]));
    this.lib = { protos: new Map(), puppets: new Map(), far: new Map() };
    for (const n of nodes) {
      if (n.mesh === undefined || !LIBRARY_ROOTS.has(n.path[0])) continue;
      if (n.path[0] === 'protos') this.lib.protos.set(n.name.replace(/^proto\//, ''), n);
      else if (n.path[0] === 'puppets') this.lib.puppets.set(n.name.replace(/^puppet\//, ''), n.mesh);
      else if (n.path[0] === 'lods' && n.og.of) this.lib.far.set(n.og.of, n.mesh);
    }
    this.stats = { instances: 0, uniqueMeshes: 0, batches: 0, libraryDrawn: 0, staticMeshes: 0 };
    this.batches = [];
    this.instIndex = new Map(); // node name -> {batch, i, node}
    this.buildStatic(meshes);
    this.buildDynamic(meshes);
    this.buildPuppets(meshes);
    this.lodCfg = { nearPx: 160, margin: 0.08 };
    this.lodStats = { near: 0, far: 0, culled: 0, tris: 0, at: 0 };
    this._frustum = new THREE.Frustum();
    this._lastView = new THREE.Matrix4();
    this._lastBucket = -1e9;
  }
  farPrims(meshIndex) {
    const name = this.pkg.json.meshes[meshIndex].name;
    const fi = this.lib.far.get(name);
    return fi !== undefined ? this.pkg.meshes[fi].prims : null;
  }
  buildStatic(meshes) {
    const byMesh = new Map();
    for (const n of this.pkg.nodes) {
      if (n.mesh === undefined || LIBRARY_ROOTS.has(n.path[0])) continue;
      if (n.name === 'terrain' || n.name === 'water' || n.og.kind === 'terrain' || n.og.kind === 'water') {
        for (const p of meshes[n.mesh].prims) {
          const m = new THREE.Mesh(shareGeometry(p.geometry), mat(p.materialName, { instanced: false }));
          m.matrixAutoUpdate = false; m.matrix.copy(n.matrix); m.matrixWorldNeedsUpdate = true;
          m.castShadow = n.og.kind === 'terrain' && p.materialName !== 'og_water';
          m.receiveShadow = true;
          m.name = n.name;
          if (n.og.kind === 'terrain') (this.terrain ||= []).push(m); else (this.water ||= []).push(m);
          this.root.add(m);
        }
        this.stats.staticMeshes++;
        continue;
      }
      if (!byMesh.has(n.mesh)) byMesh.set(n.mesh, []);
      byMesh.get(n.mesh).push(n);
    }
    this.farLayer = new FarLayer();
    for (const [mi, list] of byMesh) {
      const sway = Math.max(0, ...list.map((n) => n.og.sway || 0));
      const b = new LodBatch(meshes[mi].prims, this.farPrims(mi), list.length, { sway, name: meshes[mi].name, farLayer: this.farLayer });
      list.forEach((n, i) => {
        b.setItem(i, n.matrix, { sway: n.og.sway || 0, id: n.name }); this.instIndex.set(n.name, { batch: b, i, node: n });
        if (b.farLayer) this.farLayer.add(b.farPrims, n.matrix, b.gBase + i, n.og.sway || 0, (i * 2.399) % 6.283);
      });
      b.setCount(list.length);
      b.addTo(this.root);
      b.static = true;
      this.batches.push(b);
      this.stats.instances += list.length;
    }
    this.farLayer.build(this.root);
    this.stats.uniqueMeshes = byMesh.size;
    this.stats.batches = this.batches.length;
  }
  buildDynamic(meshes) {
    // world.json `dynamic` maps simulation kinds to library prototypes (proto/<name>)
    const dyn = this.pkg.world.dynamic || {};
    this.dyn = {};
    this.dynMissing = [];
    for (const [kind, protoName] of Object.entries(dyn)) {
      const node = this.lib.protos.get(protoName);
      if (!node) { this.dynMissing.push(`${kind}:${protoName}`); continue; }
      const cap = ['house', 'bridge'].includes(kind) ? 64 : 384;
      const b = new LodBatch(meshes[node.mesh].prims, this.farPrims(node.mesh), cap, { sway: node.og.sway || (['pine', 'birch', 'berry', 'sapling'].includes(kind) ? 0.35 : 0), name: `dyn/${kind}` });
      b.proto = protoName; b.protoMesh = this.pkg.json.meshes[node.mesh].name;
      b.addTo(this.root);
      this.dyn[kind] = b;
      this.batches.push(b);
    }
    if (this.dynMissing.length) console.warn('[omni] dynamic prototypes missing from the library:', this.dynMissing.join(', '));
  }
  buildPuppets(meshes) {
    // One merged mesh per (look, material class); each vertex knows its part, each agent instance
    // reads its part matrices from a float texture (row = agent slot, 4 texels per part).
    const list = this.pkg.world.puppets && this.pkg.world.puppets.length ? this.pkg.world.puppets : Object.entries(DEFAULT_PARTS).map(([kind, parts]) => ({ kind, parts }));
    this.pup = {};
    this.pupMissing = [];
    const CAP = 48;
    for (const { kind: key, parts } of list) {
      const base = key.split('@')[0];
      const bins = new Map();
      let missing = 0;
      parts.forEach((pname, pi) => {
        const mi = this.lib.puppets.get(`${key}/${pname}`) ?? this.lib.puppets.get(`${base}/${pname}`);
        if (mi === undefined) { this.pupMissing.push(`${key}/${pname}`); missing++; return; }
        for (const p of meshes[mi].prims) {
          let bn = bins.get(p.materialName);
          if (!bn) bins.set(p.materialName, bn = { pos: [], nrm: [], col: [], aux: [], part: [], idx: [], v: 0 });
          const G = p.geometry, P = G.attributes.position, N = G.attributes.normal, C = G.attributes.color, A = G.attributes._og_aux;
          for (let k = 0; k < P.count; k++) {
            bn.pos.push(P.getX(k), P.getY(k), P.getZ(k));
            if (N) bn.nrm.push(N.getX(k), N.getY(k), N.getZ(k)); else bn.nrm.push(0, 1, 0);
            if (C) bn.col.push(C.getX(k), C.getY(k), C.getZ(k)); else bn.col.push(0.7, 0.7, 0.7);
            if (A) bn.aux.push(A.getX(k), A.getY(k)); else bn.aux.push(0.85, 0);
            bn.part.push(pi);
          }
          if (G.index) for (let k = 0; k < G.index.count; k++) bn.idx.push(bn.v + G.index.getX(k)); else for (let k = 0; k < P.count; k++) bn.idx.push(bn.v + k);
          bn.v += P.count;
        }
      });
      const W = parts.length * 4;
      const data = new Float32Array(W * CAP * 4);
      const tex = new THREE.DataTexture(data, W, CAP, THREE.RGBAFormat, THREE.FloatType);
      tex.minFilter = tex.magFilter = THREE.NearestFilter; tex.needsUpdate = true;
      const meshesOut = [];
      for (const [mname, bn] of bins) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(bn.pos, 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute(bn.nrm, 3));
        g.setAttribute('color', new THREE.Float32BufferAttribute(bn.col, 3));
        g.setAttribute('_og_aux', new THREE.Float32BufferAttribute(bn.aux, 2));
        g.setAttribute('aPart', new THREE.Float32BufferAttribute(bn.part, 1));
        g.setIndex(bn.v > 65535 ? new THREE.Uint32BufferAttribute(bn.idx, 1) : new THREE.Uint16BufferAttribute(bn.idx, 1));
        g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
        const m = new THREE.InstancedMesh(g, makeMaterial(mname, { puppet: true, pupTex: tex }), CAP);
        m.customDepthMaterial = makePuppetDepthMaterial(tex);
        m.count = 0; m.visible = false; m.frustumCulled = false; m.castShadow = true; m.receiveShadow = true;
        m.name = `puppet/${key}/${mname}`;
        this.root.add(m); meshesOut.push(m);
      }
      this.pup[key] = { parts, missing, tex, data, W, cap: CAP, meshes: meshesOut, count: 0 };
    }
    if (this.pupMissing.length) console.error('[omni] puppet parts missing:', this.pupMissing.join(', '));
  }
  lookKey(kind, look) { const k = look ? `${kind}@${look}` : kind; return this.pup[k] ? k : kind; }
  // --- LOD and culling -------------------------------------------------------------------
  updateLod(camera, drawH, now, force = false) {
    camera.updateMatrixWorld();
    const moved = !this._lastView.equals(camera.matrixWorld);
    const dt = now - this._lastBucket;
    if (!force && !(moved && dt > 90) && dt < 350) return false;
    this._lastView.copy(camera.matrixWorld); this._lastBucket = now;
    this._frustum.setFromProjectionMatrix(_m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const pxPerUnit = drawH / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    let near = 0, far = 0, total = 0, tris = 0;
    for (const b of this.batches) {
      tris += b.bucket(this._frustum, camera.position, pxPerUnit, this.lodCfg.nearPx, this.lodCfg.margin);
      near += b.drawn.near; far += b.drawn.far; total += b.count;
    }
    this.farLayer.commit();
    Object.assign(this.lodStats, { near, far, culled: total - near - far, tris: Math.round(tris), at: now });
    return true;
  }
  setShadowPolicy(farCasts) { for (const b of this.batches) if (b.far) b.far.setCast(farCasts); this.farLayer.setCast(farCasts); }
  // --- per-tick updates -------------------------------------------------------------------
  updateDynamic(snap) {
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
    const counts = {};
    const put = (kind, mtx, id) => { const b = this.dyn[kind]; if (!b) return; const i = counts[kind] || 0; if (i >= b.capacity) return; b.setItem(i, mtx, { id }); counts[kind] = i + 1; };
    for (const pl of snap.plants || []) {
      const g = Math.max(0, Math.min(1, pl.growth));
      // young plants are saplings from the library; they grow into the planted kind
      const young = g < 0.22 && this.dyn.sapling;
      const k = young ? 0.55 + g * 2.2 : 0.3 + 0.7 * (1 - Math.pow(1 - g, 2.0));
      put(young ? 'sapling' : pl.kind, m4.compose(p.fromArray(pl.pos), q.setFromAxisAngle(Y, pl.yaw || 0), s.set(k, k, k)), `plant:${pl.id}`);
    }
    for (const b of snap.builds || []) {
      const pr = Math.max(0, Math.min(1, b.progress));
      const e = 1 - Math.pow(1 - pr, 3);
      put(b.kind, m4.compose(p.fromArray(b.pos).setY(b.pos[1] - 0.05 * (1 - e)), q.setFromAxisAngle(Y, b.yaw || 0), s.set(0.7 + 0.3 * e, Math.max(0.05, e), 0.7 + 0.3 * e)), `build:${b.id}`);
    }
    for (const [kind, b] of Object.entries(this.dyn)) b.setCount(counts[kind] || 0);
    this._lastBucket = -1e9; // force a re-bucket next frame
    // POIs switched off in the simulation dim their instance's glow
    const off = new Set(snap.pois_off || []);
    if (off.size || this._offPrev) {
      for (const [name, rec] of this.instIndex) rec.batch.glow[rec.i] = off.has(name) || off.has(rec.node.og.id) ? 0 : 1;
      this._offPrev = off.size > 0;
    }
  }
  // agents: interpolated list with parts [[px,py,pz,qx,qy,qz,qw],...]
  updatePuppets(agents, lookOf) {
    const m4 = this._pm ||= new THREE.Matrix4(), q = this._pq ||= new THREE.Quaternion(), p = this._pp ||= new THREE.Vector3(), one = this._p1 ||= new THREE.Vector3(1, 1, 1);
    for (const P of Object.values(this.pup)) P.count = 0;
    for (const a of agents) {
      if (!a.parts) continue;
      const P = this.pup[this.lookKey(a.kind, lookOf(a))]; if (!P || P.count >= P.cap) continue;
      const row = P.count++ * P.W * 4;
      const n = Math.min(P.parts.length, a.parts.length);
      for (let k = 0; k < n; k++) {
        const t = a.parts[k];
        m4.compose(p.set(t[0], t[1], t[2]), q.set(t[3], t[4], t[5], t[6]), one);
        P.data.set(m4.elements, row + k * 16);
      }
    }
    for (const P of Object.values(this.pup)) {
      for (const m of P.meshes) { m.count = P.count; m.visible = P.count > 0; }
      if (P.count) P.tex.needsUpdate = true;
    }
  }
  // instance pick: nearest static or dynamic object hit by the ray
  pick(ray, maxT = Infinity) {
    let best = null;
    for (const b of this.batches) {
      const h = b.pick(ray, best ? best.t : maxT);
      if (h) best = { ...h, batch: b, id: b.ids[h.i] };
    }
    if (!best) return null;
    const rec = this.instIndex.get(best.id);
    return { id: best.id, t: best.t, point: best.point, node: rec ? rec.node : null, proto: best.batch.proto || best.batch.name, dynamic: !best.batch.static };
  }
  // what the renderer would draw from the library roots (should always be 0)
  libraryDrawCount() {
    let n = 0;
    this.root.traverse((o) => { if (o.isMesh && o.visible && /^(proto|lod)\//.test(o.name)) n++; });
    return n;
  }
}
