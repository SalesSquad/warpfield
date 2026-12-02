// ============================================================================================
//  STUB SIMULATION — a clearly labelled JavaScript STAND-IN for og-sim (Rust, wasm32).
//  It emits SPEC-shaped snapshots (docs/SPEC.md section 2) with a few wandering inhabitants so the
//  renderer and the studio UI can be built before og_sim.wasm exists. It is NOT the simulation:
//  no path planning, no contact-aware locomotion (legs are simple forward kinematics, not IK),
//  no cross-platform determinism guarantee. Replace it by shipping dist/og_sim.wasm.
// ============================================================================================
const DT = 1 / 30;
const DAY_TICKS = 30 * 60 * 8; // one day = 8 real minutes at 1x
const TAU = Math.PI * 2;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const r4 = (v) => Math.round(v * 1e4) / 1e4;

// --- tiny quaternion helpers ([x,y,z,w]) --------------------------------------------------
const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qaxis = (ax, ay, az, ang) => { const s = Math.sin(ang / 2); return [ax * s, ay * s, az * s, Math.cos(ang / 2)]; };
const qrot = (q, v) => {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2], iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2];
  return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
};
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const part = (p, q) => [r4(p[0]), r4(p[1]), r4(p[2]), r4(q[0]), r4(q[1]), r4(q[2]), r4(q[3])];

// --- deterministic RNG (mulberry32, state is one u32 kept in the save) ---------------------
function nextRand(st) {
  st.rng = (st.rng + 0x6d2b79f5) >>> 0;
  let t = st.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function parseGrid(buf) {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(...new Uint8Array(buf, 0, 4));
  if (magic !== 'OGGR') throw new Error('grid.bin: bad magic');
  const n = dv.getUint32(8, true);
  const g = { n, ox: dv.getFloat32(12, true), oz: dv.getFloat32(16, true), cell: dv.getFloat32(20, true) };
  g.height = new Float32Array(buf.slice(24, 24 + n * n * 4));
  const o = 24 + n * n * 4;
  g.walk = new Uint8Array(buf, o, n * n);
  g.water = new Uint8Array(buf, o + n * n, n * n);
  g.region = new Uint8Array(buf, o + 2 * n * n, n * n);
  g.h = (x, z) => {
    const fx = (x - g.ox) / g.cell - 0.5, fz = (z - g.oz) / g.cell - 0.5;
    const ix = Math.max(0, Math.min(n - 2, Math.floor(fx))), iz = Math.max(0, Math.min(n - 2, Math.floor(fz)));
    const tx = Math.min(1, Math.max(0, fx - ix)), tz = Math.min(1, Math.max(0, fz - iz));
    const H = g.height, i = iz * n + ix;
    return (H[i] * (1 - tx) + H[i + 1] * tx) * (1 - tz) + (H[i + n] * (1 - tx) + H[i + n + 1] * tx) * tz;
  };
  g.cellAt = (x, z) => {
    const ix = Math.floor((x - g.ox) / g.cell), iz = Math.floor((z - g.oz) / g.cell);
    if (ix < 0 || iz < 0 || ix >= n || iz >= n) return -1;
    return iz * n + ix;
  };
  g.walkable = (x, z) => { const i = g.cellAt(x, z); return i >= 0 && g.walk[i] > 0; };
  return g;
}

export function sunFor(tod, season, cloud) { // same model as og-sim env::sun
  const th = TAU * (tod - 0.25);
  const s = Math.sin(th), c = Math.cos(th);
  const hmax = 0.72 + 0.22 * Math.sin(TAU * season);
  const y = hmax * s, hc = Math.sqrt(Math.max(0, 1 - y * y));
  const l = Math.hypot(hc * c, y, hc * s) || 1;
  const dir = [(hc * c) / l, y / l, (hc * s) / l];
  const k = smooth(0, 0.45, y), inten = smooth(-0.06, 0.12, y) * (1 - 0.65 * cloud);
  const moonK = (1 - smooth(-0.12, 0, y)) * (1 - 0.5 * cloud);
  const color = [0, 1, 2].map((i) => ([1, 0.45, 0.22][i] * (1 - k) + [1, 0.95, 0.88][i] * k) * inten + [0.1, 0.13, 0.22][i] * moonK);
  const a = smooth(-0.12, 0.3, y), grey = 1 - 0.35 * cloud;
  const ambient = [0, 1, 2].map((i) => ([0.03, 0.04, 0.085][i] * (1 - a) + [0.36, 0.43, 0.56][i] * a) * grey);
  return { dir, color, ambient, elevation: y };
}

const WEATHER = {
  clear: { cloud: 0.1, rain: 0, snow: 0, fog: 0.04, wind: 1.5, temp: 16 },
  cloudy: { cloud: 0.7, rain: 0, snow: 0, fog: 0.12, wind: 3, temp: 12 },
  rain: { cloud: 0.85, rain: 0.75, snow: 0, fog: 0.22, wind: 4, temp: 9 },
  snow: { cloud: 0.8, rain: 0, snow: 0.8, fog: 0.28, wind: 2.5, temp: -4 },
  storm: { cloud: 1, rain: 1, snow: 0, fog: 0.35, wind: 11, temp: 7 },
};
const AUTO_SEQ = ['clear', 'clear', 'cloudy', 'rain', 'cloudy', 'clear', 'snow', 'cloudy'];

export function createStubSim(pkg, { seed } = {}) {
  const world = pkg.world;
  const grid = pkg.grid || parseGrid(pkg.gridBytes);
  const pois = world.pois || [];
  const poiOf = (kind) => pois.filter((p) => p.kind === kind);
  let st;

  function fresh(sd) {
    const s = {
      v: 1, impl: 'stub', seed: sd >>> 0, tick: 0, rng: (sd ^ 0x9e3779b9) >>> 0, tod: 0.30, day: 0,
      weatherMode: 'auto', wcur: { ...WEATHER.clear }, wkey: 'clear', wetness: 0, snowCover: 0, windDir: 0.6,
      agents: [], plants: [], builds: [], village: { wood: 12, food: 8, population: 0 }, events: [], nextId: 1, toggles: {},
    };
    st = s;
    for (const sp of world.spawns || []) spawn(sp.kind, sp.pos[0], sp.pos[2], sp.name, sp.home);
    return s;
  }
  function event(kind, by, pos, extra = {}) {
    st.events.push({ tick: st.tick, kind, by, pos: pos.map(r4), ...(extra.what ? { detail: extra.what } : {}), ...extra });
    if (st.events.length > 40) st.events.splice(0, st.events.length - 40);
  }
  function spawn(kind, x, z, name, home = null) {
    const id = st.nextId++;
    const tints = [[0.2, 0.56, 0.56], [0.78, 0.26, 0.24], [0.24, 0.42, 0.66], [0.94, 0.78, 0.3], [0.36, 0.58, 0.3], [0.7, 0.64, 0.9], [0.86, 0.68, 0.38], [0.46, 0.28, 0.36]];
    const a = {
      id, kind, name: name || `${kind}-${id}`, x, z, y: grid.h(x, z), yaw: nextRand(st) * TAU, speed: 0, state: kind === 'bird' ? 'fly' : 'idle',
      goal: null, gx: null, gz: null, carry: null, timer: 30 + Math.floor(nextRand(st) * 90), phase: nextRand(st) * TAU, home,
      needs: { hunger: 0.2 + nextRand(st) * 0.3, energy: 0.6 + nextRand(st) * 0.3, social: nextRand(st), curiosity: nextRand(st) },
      tint: tints[(id - 1) % tints.length], cx: x, cz: z, say: null, sayT: 0,
    };
    if (kind === 'bird') a.y = grid.h(x, z) + 6 + nextRand(st) * 3;
    st.agents.push(a);
    if (kind === 'villager') st.village.population++;
    return a;
  }
  function pickGoal(a) {
    const R = () => nextRand(st);
    const night = st.tod < 0.22 || st.tod > 0.86;
    let target = null, goal = null;
    if (a.kind === 'villager') {
      if (night && a.home) { target = pois.find((p) => p.id === a.home); goal = 'home'; }
      else if (a.needs.hunger > 0.65) { const c = [...poiOf('food_source'), ...poiOf('market')]; target = c[Math.floor(R() * c.length)]; goal = target?.kind === 'market' ? 'market' : 'berries'; }
      else if (a.needs.energy < 0.25 && a.home) { target = pois.find((p) => p.id === a.home); goal = 'rest'; }
      else if (a.needs.social > 0.6) { const c = [...poiOf('campfire'), ...poiOf('water_source'), ...poiOf('market')]; target = c[Math.floor(R() * c.length)]; goal = 'gather'; }
      else {
        const c = pois.filter((p) => ['viewpoint', 'lab', 'school', 'grotto', 'wood_source', 'water_source', 'bridge_site', 'build_site'].includes(p.kind));
        target = c[Math.floor(R() * c.length)]; goal = target ? target.id : 'wander';
      }
      if (target) { a.gx = target.pos[0] + (R() - 0.5) * 2.5; a.gz = target.pos[2] + (R() - 0.5) * 2.5; a.goal = goal; return; }
    }
    const range = a.kind === 'fox' ? 12 : a.kind === 'bot' ? 6 : 8;
    const cx = a.kind === 'bot' ? (pois.find((p) => p.kind === 'lab')?.pos[0] ?? a.cx) : a.cx;
    const cz = a.kind === 'bot' ? (pois.find((p) => p.kind === 'lab')?.pos[2] ?? a.cz) : a.cz;
    a.gx = cx + (R() * 2 - 1) * range; a.gz = cz + (R() * 2 - 1) * range; a.goal = 'wander';
  }
  function arrive(a) {
    const R = () => nextRand(st);
    const g = a.goal;
    a.gx = a.gz = null;
    if (a.kind !== 'villager') { a.goal = null; a.state = a.kind === 'bird' ? 'fly' : 'idle'; a.timer = 40 + Math.floor(R() * 120); return; }
    if (g === 'home') { a.state = 'sleep'; a.timer = 600; }
    else if (g === 'rest') { a.state = 'sleep'; a.timer = 300; }
    else if (g === 'berries' || g === 'market') { a.state = 'eat'; a.timer = 150; a.needs.hunger = Math.max(0, a.needs.hunger - 0.6); event('ate', a.name, [a.x, a.y, a.z], { agent: a.id }); }
    else if (g === 'gather') { a.state = 'talk'; a.timer = 200; a.needs.social = Math.max(0, a.needs.social - 0.6); a.say = ['Hyvää päivää!', 'Nice weather.', 'Have you seen the fox?', 'The river is high today.'][Math.floor(R() * 4)]; a.sayT = 120; }
    else if (g === 'woodlot') { a.state = 'work'; a.timer = 240; a.carry = 'wood'; st.village.wood++; }
    else if (g === 'called') { a.state = 'idle'; a.timer = 150; a.say = 'You called?'; a.sayT = 90; event('arrived', a.name, [a.x, a.y, a.z], { agent: a.id }); }
    else {
      a.state = 'work'; a.timer = 160; a.needs.curiosity = Math.max(0, a.needs.curiosity - 0.5);
      if (R() < 0.25) { const kinds = ['pine', 'birch', 'berry']; const k = kinds[Math.floor(R() * 3)]; plant(k, a.x + 1.2, a.z + 0.6, a.name); }
    }
    a.goal = null;
  }
  function plant(kind, x, z, by) {
    const y = grid.h(x, z);
    st.plants.push({ id: st.nextId++, kind, pos: [x, y, z], growth: 0.05, yaw: nextRand(st) * TAU });
    event('planted', by, [x, y, z], { what: kind });
  }
  function stepAgent(a) {
    a.phase += 0;
    if (a.sayT > 0 && --a.sayT === 0) a.say = null;
    const n = a.needs;
    n.hunger = Math.min(1, n.hunger + 0.00006); n.social = Math.min(1, n.social + 0.00008); n.curiosity = Math.min(1, n.curiosity + 0.0001);
    n.energy = a.state === 'sleep' ? Math.min(1, n.energy + 0.0012) : Math.max(0, n.energy - 0.00005);
    if (a.gx === null) {
      a.speed = 0;
      if (a.carry && a.state !== 'work' && a.kind === 'villager' && nextRand(st) < 0.002) a.carry = null;
      if (--a.timer <= 0) { pickGoal(a); a.state = a.kind === 'bird' ? 'fly' : a.goal === 'called' ? 'run' : 'walk'; }
    } else {
      const dx = a.gx - a.x, dz = a.gz - a.z, d = Math.hypot(dx, dz);
      const base = a.kind === 'fox' ? 1.7 : a.kind === 'bird' ? 3.2 : a.kind === 'bot' ? 1.0 : a.state === 'run' ? 2.2 : 1.05;
      if (d < 0.4) { arrive(a); return; }
      let want = Math.atan2(dx, dz);
      // simple steering: if the cell ahead is blocked, try turning (not path planning)
      if (a.kind !== 'bird') {
        let ok = false;
        for (const off of [0, 0.5, -0.5, 1.0, -1.0, 1.6, -1.6, 2.4, -2.4]) {
          const t = want + off;
          if (grid.walkable(a.x + Math.sin(t) * 0.8, a.z + Math.cos(t) * 0.8)) { want = t; ok = true; break; }
        }
        if (!ok) { a.gx = a.gz = null; a.goal = null; a.state = 'idle'; a.timer = 30; return; }
      }
      let dy = want - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      a.yaw += dy * Math.min(1, 6 * DT);
      a.speed += (base - a.speed) * Math.min(1, 4 * DT);
      a.x += Math.sin(a.yaw) * a.speed * DT; a.z += Math.cos(a.yaw) * a.speed * DT;
    }
    const gy = grid.h(a.x, a.z);
    if (a.kind === 'bird') a.y += (gy + 7 + 2 * Math.sin(st.tick * 0.01 + a.id) - a.y) * 0.02;
    else if (a.kind === 'bot') a.y = gy + 0.55 + 0.06 * Math.sin(st.tick * 0.08 + a.id);
    else a.y = gy;
    const stride = a.kind === 'fox' ? 0.55 : 0.62;
    a.phase = (a.phase + (a.speed * DT * TAU) / (2 * stride)) % TAU;
  }
  function stepWorld() {
    st.tick++;
    st.tod += 1 / DAY_TICKS;
    if (st.tod >= 1) { st.tod -= 1; st.day++; }
    if (st.weatherMode === 'auto' && st.tick % 2400 === 0) st.wkey = AUTO_SEQ[Math.floor(nextRand(st) * AUTO_SEQ.length)];
    const tgt = WEATHER[st.weatherMode === 'auto' ? st.wkey : st.weatherMode];
    for (const k of ['cloud', 'rain', 'snow', 'fog', 'wind', 'temp']) st.wcur[k] += (tgt[k] - st.wcur[k]) * 0.004;
    st.windDir += 0.0004 * Math.sin(st.tick * 0.0007);
    st.wetness = Math.min(1, Math.max(0, st.wetness + st.wcur.rain * 0.0008 - 0.00025));
    st.snowCover = Math.min(1, Math.max(0, st.snowCover + st.wcur.snow * 0.0006 - (st.wcur.temp > 2 ? 0.0004 : 0)));
    for (const p of st.plants) if (p.growth < 1) p.growth = Math.min(1, p.growth + 0.0009);
    for (const b of st.builds) if (b.progress < 1) { b.progress = Math.min(1, b.progress + 0.0011); if (b.progress >= 1) event('built', 'village', b.pos, { what: b.kind }); }
    for (const a of st.agents) stepAgent(a);
  }
  function pose(a) {
    const q0 = qaxis(0, 1, 0, a.yaw);
    const base = [a.x, a.y, a.z];
    const amp = Math.min(1, a.speed / 1.2);
    const ph = a.phase, t = st.tick * DT;
    if (a.kind === 'villager') {
      const sleeping = a.state === 'sleep';
      const bob = 0.025 * amp * Math.abs(Math.cos(ph)) + (amp < 0.05 ? 0.004 * Math.sin(t * 2 + a.id) : 0);
      const hip = add(base, [0, (sleeping ? 0.28 : 0.5) + bob, 0]);
      const work = a.state === 'work' || a.state === 'eat' ? Math.sin(t * 6 + a.id) : 0;
      const qT = qmul(q0, qaxis(1, 0, 0, 0.06 * amp + (sleeping ? -0.25 : 0) + 0.08 * Math.abs(work)));
      const parts = [part(hip, qT)];
      const neck = add(hip, qrot(qT, [0, 0.36, 0]));
      const talk = a.state === 'talk' ? 0.12 * Math.sin(t * 5 + a.id) : 0;
      parts.push(part(neck, qmul(qT, qaxis(1, 0, 0, -0.04 + talk + (sleeping ? 0.4 : 0)))));
      for (const s of [1, -1]) { // left (+x) then right
        const sw = (sleeping ? 1.2 : 0) + amp * 0.5 * Math.sin(ph + (s > 0 ? 0 : Math.PI));
        const knee = sleeping ? 1.5 : amp * 0.7 * Math.max(0, Math.sin(ph + (s > 0 ? 0 : Math.PI) - 1.2)) + 0.04;
        const hp = add(hip, qrot(qT, [s * 0.11, 0, 0]));
        const qTh = qmul(q0, qaxis(1, 0, 0, -sw));
        const kp = add(hp, qrot(qTh, [0, -0.26, 0]));
        const qSh = qmul(qTh, qaxis(1, 0, 0, knee));
        const ap = add(kp, qrot(qSh, [0, -0.24, 0]));
        parts.push(part(hp, qTh), part(kp, qSh), part(ap, qmul(q0, qaxis(1, 0, 0, sleeping ? -0.3 : 0))));
      }
      for (const s of [1, -1]) {
        const sw = amp * 0.45 * Math.sin(ph + (s > 0 ? Math.PI : 0)) + (s < 0 ? 0.9 * Math.max(0, work) : 0) + (a.state === 'talk' && s > 0 ? 0.5 + talk * 2 : 0);
        const sh = add(hip, qrot(qT, [s * 0.17, 0.3, 0]));
        const qU = qmul(qT, qmul(qaxis(1, 0, 0, -sw), qaxis(0, 0, 1, s * 0.12)));
        const el = add(sh, qrot(qU, [0, -0.17, 0]));
        parts.push(part(sh, qU), part(el, qmul(qU, qaxis(1, 0, 0, -0.35 - 0.3 * amp))));
      }
      return parts;
    }
    if (a.kind === 'fox') {
      const body = add(base, [0, 0.36 + 0.02 * amp * Math.abs(Math.sin(ph)), 0]);
      const qB = q0;
      const parts = [part(body, qB), part(add(body, qrot(qB, [0, 0.08, 0.36])), qmul(qB, qaxis(1, 0, 0, -0.1 + 0.05 * Math.sin(t * 1.3 + a.id)))), part(add(body, qrot(qB, [0, 0.05, -0.32])), qmul(qmul(qB, qaxis(0, 1, 0, 0.35 * Math.sin(t * 3 + a.id))), qaxis(1, 0, 0, 2.094)))];
      for (const [sx, sz, off] of [[1, 1, 0], [-1, 1, Math.PI], [1, -1, Math.PI], [-1, -1, 0]]) {
        const sw = amp * 0.55 * Math.sin(ph + off);
        const hp = add(body, qrot(qB, [sx * 0.09, 0, sz * 0.22]));
        const qU = qmul(qB, qaxis(1, 0, 0, -sw));
        const kp = add(hp, qrot(qU, [0, -0.19, 0]));
        parts.push(part(hp, qU), part(kp, qmul(qU, qaxis(1, 0, 0, (sz > 0 ? -1 : 1) * 0.35 * amp * Math.max(0, Math.sin(ph + off - 1))))));
      }
      return parts;
    }
    if (a.kind === 'bird') {
      const body = [a.x, a.y + 0.05 * Math.sin(t * 9 + a.id), a.z];
      const flap = 0.7 * Math.sin(t * 14 + a.id);
      return [part(body, q0), part(add(body, qrot(q0, [0.05, 0.02, 0])), qmul(q0, qaxis(0, 0, 1, flap))), part(add(body, qrot(q0, [-0.05, 0.02, 0])), qmul(q0, qaxis(0, 0, 1, -flap)))];
    }
    const body = add(base, [0, 0.25, 0]);
    const qB = qmul(q0, qaxis(1, 0, 0, 0.12 * amp));
    return [part(body, qB), part(add(body, qrot(qB, [0, 0.22, 0])), qmul(q0, qaxis(0, 1, 0, 0.3 * Math.sin(t * 0.9 + a.id))))];
  }
  function snapshot() {
    const w = st.wcur, sun = sunFor(st.tod, (st.day % 28) / 28, w.cloud);
    const wm = w.wind * (0.8 + 0.2 * Math.sin(st.tick * 0.013));
    return {
      tick: st.tick, sim: 'stub',
      time: { day: st.day, tod: r4(st.tod), season: r4((st.day % 28) / 28), sun_dir: sun.dir.map(r4), sun_color: sun.color.map(r4), ambient: sun.ambient.map(r4) },
      weather: { cloud: r4(w.cloud), rain: r4(w.rain), snow: r4(w.snow), fog: r4(w.fog), wind: [r4(Math.cos(st.windDir) * wm), r4(Math.sin(st.windDir) * wm)], temp_c: r4(w.temp), wetness: r4(st.wetness), snow_cover: r4(st.snowCover), mode: st.weatherMode },
      agents: st.agents.map((a) => ({
        id: a.id, kind: a.kind, name: a.name, pos: [r4(a.x), r4(a.y), r4(a.z)], yaw: r4(a.yaw), speed: r4(a.speed), state: a.state, goal: a.goal, carry: a.carry,
        needs: { hunger: r4(a.needs.hunger), energy: r4(a.needs.energy), social: r4(a.needs.social), curiosity: r4(a.needs.curiosity) },
        parts: pose(a), feet: [], say: a.say, tint: a.tint, home: a.home,
      })),
      plants: st.plants.map((p) => ({ id: p.id, kind: p.kind, pos: p.pos.map(r4), growth: r4(p.growth), yaw: r4(p.yaw) })),
      builds: st.builds.map((b) => ({ id: b.id, kind: b.kind, pos: b.pos.map(r4), yaw: r4(b.yaw), progress: r4(b.progress) })),
      village: { ...st.village },
      toggles: { ...st.toggles },
      events: st.events.slice(-24),
    };
  }
  function command(c) {
    if (typeof c === 'string') { try { c = JSON.parse(c); } catch { return { ok: false, code: -1 }; } }
    const fin = (v) => typeof v === 'number' && Number.isFinite(v);
    const inside = (x, z) => grid.cellAt(x, z) >= 0;
    switch (c && c.cmd) {
      case 'plant':
        if (!['pine', 'birch', 'berry'].includes(c.kind) || !fin(c.x) || !fin(c.z) || !inside(c.x, c.z)) return { ok: false, code: -2 };
        if (grid.water[grid.cellAt(c.x, c.z)] > 10) return { ok: false, code: -3 };
        plant(c.kind, c.x, c.z, c.by || 'player'); return { ok: true, code: 0 };
      case 'set_time':
        if (!fin(c.tod)) return { ok: false, code: -2 };
        st.tod = ((c.tod % 1) + 1) % 1; return { ok: true, code: 0 };
      case 'set_weather':
        if (!(c.kind in WEATHER) && c.kind !== 'auto') return { ok: false, code: -2 };
        st.weatherMode = c.kind; if (c.kind === 'auto') st.wkey = 'clear';
        event('weather', 'player', [0, 0, 0], { what: c.kind }); return { ok: true, code: 0 };
      case 'call': {
        const a = st.agents.find((x) => x.id === c.agent);
        if (!a || !fin(c.x) || !fin(c.z) || !inside(c.x, c.z)) return { ok: false, code: -2 };
        a.gx = c.x; a.gz = c.z; a.goal = 'called'; a.state = a.kind === 'villager' ? 'run' : a.state; a.timer = 0;
        if (a.kind === 'villager') { a.say = 'Coming!'; a.sayT = 60; }
        event('called', 'player', [c.x, grid.h(c.x, c.z), c.z], { agent: a.id, what: a.name }); return { ok: true, code: 0 };
      }
      case 'feed': {
        const a = st.agents.find((x) => x.id === c.agent);
        if (!a) return { ok: false, code: -2 };
        a.needs.hunger = 0; a.say = 'Kiitos!'; a.sayT = 90;
        event('fed', 'player', [a.x, a.y, a.z], { agent: a.id, what: a.name }); return { ok: true, code: 0 };
      }
      case 'build':
        if (!['house', 'bridge', 'lantern'].includes(c.kind) || !fin(c.x) || !fin(c.z) || !inside(c.x, c.z)) return { ok: false, code: -2 };
        st.builds.push({ id: st.nextId++, kind: c.kind, pos: [c.x, grid.h(c.x, c.z), c.z], yaw: fin(c.yaw) ? c.yaw : nextRand(st) * TAU, progress: c.kind === 'lantern' ? 0.5 : 0.02 });
        event('build_started', 'player', [c.x, grid.h(c.x, c.z), c.z], { what: c.kind }); return { ok: true, code: 0 };
      case 'toggle':
        if (typeof c.poi !== 'string') return { ok: false, code: -2 };
        st.toggles[c.poi] = !st.toggles[c.poi];
        event('toggled', 'player', [0, 0, 0], { what: c.poi }); return { ok: true, code: 0 };
      case 'spawn':
        if (!['villager', 'fox', 'bird', 'bot'].includes(c.kind) || !fin(c.x) || !fin(c.z) || !inside(c.x, c.z)) return { ok: false, code: -2 };
        spawn(c.kind, c.x, c.z, c.name); return { ok: true, code: 0 };
      default:
        return { ok: false, code: -1 };
    }
  }
  const enc = new TextEncoder(), dec = new TextDecoder();
  function fnv64(str) {
    let h = 0xcbf29ce484222325n;
    const b = enc.encode(str);
    for (let i = 0; i < b.length; i++) { h ^= BigInt(b[i]); h = (h * 0x100000001b3n) & 0xffffffffffffffffn; }
    return h.toString(16).padStart(16, '0');
  }
  fresh(seed ?? world.seed ?? 1);
  return {
    kind: 'stub',
    label: 'JS stub simulation (stand-in, not og-sim)',
    tick(n = 1) { for (let i = 0; i < n; i++) stepWorld(); },
    tickCount() { return st.tick; },
    command,
    snapshot,
    save() { return enc.encode(JSON.stringify(st)); },
    restore(bytes) {
      try {
        const s = JSON.parse(dec.decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)));
        if (s.impl !== 'stub' || s.v !== 1) return false;
        st = s; return true;
      } catch { return false; }
    },
    hash() { return fnv64(JSON.stringify(st)); },
  };
}
