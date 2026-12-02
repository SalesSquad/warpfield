// Stage: WebGL2 renderer, camera, sun/moon + hemisphere lighting from the snapshot, one fitted soft
// shadow map, backdrop, precipitation, the post pipeline and quality tiers.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { U } from './materials.js';
import { WorldView } from './world.js';
import { makeBackdrop, makePrecipitation } from './atmosphere.js';
import { Post } from './post.js';

// nearPx: projected diameter (drawing-buffer px) above which an instance uses its near mesh.
// shadowEvery: shadow map refresh cadence in frames (always refreshed when the view or sun moves).
// farShadows: whether far-level instances cast shadows.
export const TIERS = {
  low: { dpr: 1.0, shadow: 1024, shadowRadius: 2.0, detail: 0, precip: 1600, nearPx: 420, shadowEvery: 4, farShadows: false, terrainShadows: false },
  medium: { dpr: 1.5, shadow: 2048, shadowRadius: 3.0, detail: 1, precip: 3500, nearPx: 260, shadowEvery: 2, farShadows: true, terrainShadows: true },
  high: { dpr: 2.0, shadow: 4096, shadowRadius: 3.5, detail: 1, precip: 6000, nearPx: 150, shadowEvery: 1, farShadows: true, terrainShadows: true },
};
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export class Stage {
  constructor(canvas, pkg) {
    this.canvas = canvas;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    r.outputColorSpace = THREE.LinearSRGBColorSpace;
    r.toneMapping = THREE.NoToneMapping;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.shadowMap.autoUpdate = false;
    this.frameNo = 0; this._shadowKey = '';
    r.info.autoReset = false;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.5, 1200);
    const b = pkg.world.bounds || { min: [-48, -4, -48], max: [48, 18, 48] };
    this.bounds = b;
    this.center = new THREE.Vector3((b.min[0] + b.max[0]) / 2, 0, (b.min[2] + b.max[2]) / 2);
    this.extent = Math.max(b.max[0] - b.min[0], b.max[2] - b.min[2]);
    this.hemi = new THREE.HemisphereLight(0xaabbcc, 0x665544, 1);
    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.035;
    this.scene.add(this.hemi, this.sun, this.sun.target);
    this.world = new WorldView(pkg);
    this.scene.add(this.world.root);
    this.backdrop = makeBackdrop();
    this.scene.add(this.backdrop);
    this.precip = makePrecipitation(TIERS.high.precip);
    this.scene.add(this.precip);
    this.post = new Post(r);
    // grid water depth texture for the water shader
    const g = pkg.grid;
    const wt = new THREE.DataTexture(g.water, g.n, g.n, THREE.RedFormat, THREE.UnsignedByteType);
    wt.minFilter = wt.magFilter = THREE.LinearFilter; wt.needsUpdate = true;
    U.uWaterTex.value = wt; U.uGridMin.value.set(g.ox, g.oz); U.uGridSize.value = g.n * g.cell;
    this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.085, minDistance: 3.5, maxDistance: this.extent * 1.9, maxPolarAngle: 1.36, minPolarAngle: 0.12, rotateSpeed: 0.6, zoomSpeed: 0.9, panSpeed: 0.9, screenSpacePanning: false });
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.tier = null;
    this.env = { night: 0, exposure: 1, grade: new THREE.Vector3(1, 1, 1) };
    this._tmp = { v: new THREE.Vector3(), v2: new THREE.Vector3() };
  }
  setTier(tier) {
    if (!TIERS[tier] || tier === this.tier) return;
    this.tier = tier;
    const T = TIERS[tier];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, T.dpr));
    this.sun.shadow.mapSize.set(T.shadow, T.shadow);
    this.sun.shadow.radius = T.shadowRadius;
    if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
    U.uDetail.value = T.detail;
    this.world.lodCfg.nearPx = T.nearPx;
    this.world.setShadowPolicy(T.farShadows);
    for (const m of this.world.terrain || []) m.castShadow = T.terrainShadows;
    this.world._lastBucket = -1e9;
    this.renderer.shadowMap.needsUpdate = true;
    this.post.configure(tier);
    this.resize();
  }
  resize() {
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.fitFov();
  }
  // World cameras are authored for a 16:10 frame; on narrower screens (phone portrait) widen the
  // vertical field of view so the same horizontal slice of the table stays in frame.
  fitFov() {
    const a = this.camera.aspect, f = this.authoredFov || this.camera.fov;
    const ref = 1.6;
    const fit = a >= ref ? f : THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(f) / 2) * ref / a));
    this.camera.fov = Math.min(fit, Math.max(f, 62));
    this.camera.updateProjectionMatrix();
  }
  setView({ eye, target, fov }) {
    if (eye) this.camera.position.fromArray(eye);
    if (target) this.controls.target.fromArray(target);
    if (fov) { this.authoredFov = fov; this.fitFov(); }
    this.camera.lookAt(this.controls.target);
    this.controls.update();
  }
  getView() {
    const r3 = (v) => v.toArray().map((x) => Math.round(x * 1000) / 1000);
    return { eye: r3(this.camera.position), target: r3(this.controls.target), fov: this.authoredFov || this.camera.fov };
  }
  applyEnv(snap, time) {
    const t = snap.time, w = snap.weather;
    const sd = new THREE.Vector3().fromArray(t.sun_dir || [0.3, 0.8, 0.3]).normalize();
    const elev = sd.y;
    const night = 1 - smooth(-0.06, 0.16, elev);
    this.env.night = night;
    // light direction: sun by day, a cool moon from the opposite side by night
    const moon = new THREE.Vector3(-sd.x, 0.75, -sd.z).normalize();
    const day = sd.clone(); day.y = Math.max(day.y, 0.1); day.normalize();
    const ld = day.lerp(moon, smooth(0.14, -0.04, elev)).normalize();
    const sc = new THREE.Color().fromArray(t.sun_color || [1, 1, 1]);
    const am = new THREE.Color().fromArray(t.ambient || [0.3, 0.35, 0.45]);
    const cloud = w.cloud || 0;
    this.sun.color.copy(sc);
    this.sun.intensity = Math.PI * 1.75 * (1 - 0.55 * cloud);
    this.hemi.color.copy(am).multiplyScalar(1.05);
    this.hemi.groundColor.copy(am).multiply(new THREE.Color(0.85, 0.7, 0.55)).multiplyScalar(0.75);
    this.hemi.intensity = Math.PI * (0.5 + 0.5 * cloud);
    // shadow fitted to what the camera looks at, snapped to texels
    const target = this.controls.target;
    const dist = this.camera.position.distanceTo(target);
    const R = Math.min(this.extent * 0.78, Math.max(10, dist * 0.62));
    const cam = this.sun.shadow.camera;
    cam.left = -R; cam.right = R; cam.top = R; cam.bottom = -R; cam.near = 1; cam.far = 320;
    cam.updateProjectionMatrix();
    const up = Math.abs(ld.y) > 0.99 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3().crossVectors(up, ld).normalize();
    const up2 = new THREE.Vector3().crossVectors(ld, right).normalize();
    const texel = (2 * R) / this.sun.shadow.mapSize.x;
    const c = target.clone();
    const cr = Math.round(c.dot(right) / texel) * texel, cu = Math.round(c.dot(up2) / texel) * texel, cf = c.dot(ld);
    const snapped = right.multiplyScalar(cr).add(up2.multiplyScalar(cu)).add(ld.clone().multiplyScalar(cf));
    this.sun.target.position.copy(snapped);
    this.sun.position.copy(snapped).addScaledVector(ld, 150);
    this.sun.target.updateMatrixWorld();
    // shared material uniforms
    U.uTime.value = time;
    U.uNight.value = night;
    U.uLights.value = t.lights !== undefined ? t.lights : night;
    this.env.lights = U.uLights.value;
    U.uWind.value.fromArray(w.wind || [1, 0]);
    U.uWet.value = w.wetness || 0;
    U.uSnowCover.value = w.snow_cover !== undefined ? w.snow_cover : Math.min(1, (w.snow || 0) * 1.2) * (w.temp_c !== undefined && w.temp_c > 3 ? 0.3 : 1);
    U.uRain.value = w.rain || 0;
    U.uSunDir.value.copy(sd); U.uSunColor.value.copy(sc);
    const sky = am.clone().multiplyScalar(1.6).lerp(sc, 0.12 * (1 - night));
    U.uSkyColor.value.copy(sky);
    const fog = w.fog || 0;
    const fogCol = am.clone().multiplyScalar(1.5).lerp(new THREE.Color(0.75, 0.74, 0.72).multiplyScalar(0.3 + 0.7 * (1 - night)), 0.35 + 0.3 * cloud);
    U.uFogColor.value.copy(fogCol);
    U.uFogDensity.value = 0.0008 + fog * 0.016 + (w.rain || 0) * 0.004 + (w.snow || 0) * 0.008;
    U.uFogHeight.value = 1.2 + fog * 2.5; U.uFogFalloff.value = 0.22;
    // fog lives behind the subject: it starts past the focus distance and never covers the set
    U.uFogStart.value = dist * 0.85; U.uFogMax.value = 0.25 + 0.4 * Math.max(fog, (w.rain || 0) * 0.6, (w.snow || 0) * 0.8);
    // backdrop: a room-toned sweep that follows the light
    // backdrop: a warm photographic paper sweep, lit by the room; never brighter than the set
    const bd = this.backdrop.material.uniforms;
    const dayK = 1 - night;
    const paper = new THREE.Color(0.42, 0.37, 0.31).multiplyScalar(0.25 + 0.75 * dayK).lerp(am.clone().multiplyScalar(0.9), 0.35 + 0.4 * night);
    bd.uHorizon.value.copy(paper).lerp(sc, 0.1 * dayK).lerp(fogCol, fog * 0.6);
    bd.uTop.value.copy(paper).multiplyScalar(0.32).lerp(fogCol, fog * 0.4);
    bd.uBottom.value.copy(paper).multiplyScalar(0.12);
    bd.uSunDir.value.copy(sd); bd.uSunColor.value.copy(sc).multiplyScalar((1 - cloud * 0.7) * 0.6);
    this.backdrop.position.copy(this.camera.position);
    // precipitation
    const rain = w.rain || 0, snow = w.snow || 0;
    const amount = Math.max(rain, snow);
    const P = this.precip, pu = P.material.uniforms;
    P.geometry.instanceCount = Math.floor(TIERS[this.tier].precip * Math.min(1, amount * 1.2));
    P.visible = P.geometry.instanceCount > 0;
    pu.uTime.value = time; pu.uSnow.value = snow > rain ? 1 : 0;
    pu.uWind.value.fromArray(w.wind || [0, 0]);
    const box = Math.min(60, Math.max(16, dist * 0.9));
    pu.uBox.value.set(box, Math.min(30, box * 0.6), box);
    pu.uCenter.value.copy(target).add(new THREE.Vector3(0, pu.uBox.value.y * 0.35, 0));
    pu.uColor.value.copy(am).multiplyScalar(1.4).add(new THREE.Color(0.25, 0.25, 0.27).multiplyScalar(1 - night * 0.7));
    pu.uSize.value = Math.max(0.6, Math.min(2.2, dist / 30));
    // exposure and grade: night is a blue-lit miniature, not black
    this.env.exposure = 1.05 + night * 1.6 + cloud * 0.25;
    this.env.grade.set(1.0 + 0.03 * (1 - night), 1.0, 0.98 - 0.02 * (1 - night) + 0.04 * night);
  }
  render(time, { forceLod = false } = {}) {
    const r = this.renderer;
    r.info.reset();
    this.frameNo++;
    const size = r.getDrawingBufferSize(this._sz ||= new THREE.Vector2());
    const rebucketed = this.world.updateLod(this.camera, size.y, performance.now(), forceLod);
    // shadows: refresh when the light frame or the instance buckets change, else on the tier cadence
    const sp = this.sun.position, key = `${sp.x.toFixed(2)},${sp.y.toFixed(2)},${sp.z.toFixed(2)},${this.sun.shadow.camera.right.toFixed(2)}`;
    if (rebucketed || key !== this._shadowKey || this.frameNo % TIERS[this.tier].shadowEvery === 0) { r.shadowMap.needsUpdate = true; this._shadowKey = key; }
    this.backdrop.position.copy(this.camera.position);
    const focus = this.camera.position.distanceTo(this.controls.target);
    this.post.render(this.scene, this.camera, { focus, time, grade: this.env.grade, exposure: this.env.exposure });
  }
}
