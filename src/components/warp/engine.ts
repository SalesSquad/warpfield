import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearSRGBColorSpace,
  Mesh,
  NoToneMapping,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  Points,
  Scene,
  ShaderMaterial,
  Timer,
  Vector2,
  WebGLRenderer,
} from "three";
import { FlightAuthority, type AuthorityPose } from "../../lib/authority/runtime";
import { MissionController } from "../../lib/authority/mission";
import { WorldRender } from "./world-render";
import { saveWorld, type SceneConfig, type SceneView } from "../../lib/world/program";
import type {
  PreviewSpec,
  PreviewTicket,
  ExactMissionReceipt,
} from "../../lib/authority/preview-types";
import { clamp, clamp01, integrate, shapeAxis } from "./motion";
import { AutopilotController, type AutopilotHandle, type AutopilotReceipt } from "./autopilot";

const MAX = 8000;
const FAR = 220;
const NEAR = 1.4;

export type WarpOptions = {
  cruise: number;
  density: number;
  muted: boolean;
  reduced: boolean;
  stage: HTMLElement;
  readout: HTMLElement;
  onError?: (message: string) => void;
  authority: FlightAuthority;
};

type Probe = {
  setSteer: (x: number, y: number) => void;
  releaseSteer: () => void;
  setBoost: (on: boolean) => void;
  setCruise: (v: number) => void;
  setLatched: (on: boolean) => void;
  getHeading: () => number;
  getPitch: () => number;
  getBank: () => number;
  getWarp: () => number;
  getStars: () => number;
  getSteer: () => number;
  getFrames: () => number;
  getTiming: () => { step: number; draw: number };
};

declare global {
  interface Window {
    __warp?: Probe;
  }
}

const streakVert = /* glsl */ `
attribute vec3 aHead;
attribute vec3 aTail;
attribute vec3 aColor;
uniform float uThickness;
uniform vec2 uResolution;
uniform float uBoost;
varying vec3 vColor;
varying float vAlong;
varying float vSide;
varying float vDepth;
void main() {
  float along = position.x;
  float side = position.y;
  vec4 headClip = projectionMatrix * modelViewMatrix * vec4(aHead, 1.0);
  vec4 tailClip = projectionMatrix * modelViewMatrix * vec4(aTail, 1.0);
  float w = mix(tailClip.w, headClip.w, along);
  vec2 headNdc = headClip.xy / max(headClip.w, 0.0001);
  vec2 tailNdc = tailClip.xy / max(tailClip.w, 0.0001);
  vec2 dir = headNdc - tailNdc;
  float len = length(dir);
  vec2 nrm = len > 0.00001 ? dir / len : vec2(1.0, 0.0);
  vec2 perp = vec2(-nrm.y, nrm.x);
  vec2 ndc = mix(tailNdc, headNdc, along);
  float taper = mix(0.18, 1.0, along);
  float depth = max(w, 0.45);
  float close = clamp(14.0 / depth, 0.4, 3.4);
  float px = uThickness * taper * close * mix(1.0, 1.35, uBoost);
  ndc += perp * side * px * vec2(2.0 / uResolution.x, 2.0 / uResolution.y);
  gl_Position = vec4(ndc * w, mix(tailClip.z, headClip.z, along), w);
  vColor = aColor;
  vAlong = along;
  vSide = side;
  vDepth = depth;
}
`;

const streakFrag = /* glsl */ `
varying vec3 vColor;
varying float vAlong;
varying float vSide;
varying float vDepth;
void main() {
  float edge = smoothstep(1.0, 0.2, abs(vSide));
  float tail = smoothstep(0.0, 0.2, vAlong);
  float bright = clamp(0.28 + 9.0 / vDepth, 0.2, 1.75);
  float head = smoothstep(0.58, 1.0, vAlong);
  vec3 col = vColor * bright * (0.22 + 0.78 * vAlong);
  col += vec3(1.0, 0.97, 0.92) * head * 0.65;
  float a = edge * tail;
  if (a < 0.02) discard;
  gl_FragColor = vec4(col, a);
}
`;

const pointVert = /* glsl */ `
attribute vec3 aColor;
uniform float uBoost;
varying vec3 vColor;
varying float vDepth;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  vDepth = max(-mv.z, 0.45);
  vColor = aColor;
  float size = mix(2.15, 3.5, uBoost) * (24.0 / vDepth);
  gl_PointSize = clamp(size, 1.1, 18.0);
}
`;

const pointFrag = /* glsl */ `
varying vec3 vColor;
varying float vDepth;
void main() {
  vec2 p = gl_PointCoord - vec2(0.5);
  float d = length(p);
  float a = smoothstep(0.5, 0.08, d);
  if (a < 0.02) discard;
  float bright = clamp(0.4 + 8.0 / vDepth, 0.3, 1.8);
  gl_FragColor = vec4(vColor * bright, a);
}
`;

const bgVert = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const bgFrag = /* glsl */ `
varying vec2 vUv;
uniform float uAlpha;
uniform float uYaw;
uniform float uPitch;
uniform float uBoost;
uniform float uTime;
uniform float uMood;
void main() {
  vec2 uv = vUv;
  float yaw = uYaw;
  float pitch = uPitch;
  vec2 c1 = vec2(0.28 + sin(yaw * 0.55) * 0.28, 0.66 + sin(pitch * 0.7 + uTime * 0.03) * 0.12);
  vec2 c2 = vec2(0.74 + cos(yaw * 0.42) * 0.22, 0.32 + cos(pitch * 0.5) * 0.16);
  vec2 c3 = vec2(0.5 + sin(yaw * 0.21 + 1.7) * 0.18, 0.48);
  float n1 = exp(-dot(uv - c1, uv - c1) * 3.6);
  float n2 = exp(-dot(uv - c2, uv - c2) * 4.4);
  float n3 = exp(-dot(uv - c3, uv - c3) * 2.2);
  vec3 col = vec3(0.012, 0.014, 0.028);
  col += vec3(0.03, 0.05, 0.11) * n1;
  float m = clamp(uMood, 0.0, 2.0);
  vec3 lobe = mix(vec3(0.11, 0.055, 0.016), vec3(0.05, 0.10, 0.18), smoothstep(0.0, 1.0, m));
  lobe = mix(lobe, vec3(0.12, 0.045, 0.16), smoothstep(1.0, 2.0, m));
  col += lobe * n2 * (0.55 + uBoost * 0.75);
  col += vec3(0.02, 0.025, 0.05) * n3;
  vec2 q = (uv - 0.5) * vec2(1.2, 1.05);
  float vig = smoothstep(0.28, 1.15, length(q));
  col = mix(col, col * 0.22, vig);
  gl_FragColor = vec4(col, uAlpha);
}
`;

function hash(i: number): number {
  let n = Math.imul(i, 374761393) + 668265263;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

class WarpAudio {
  muted = false;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private noiseGain: GainNode | null = null;
  private oscA: OscillatorNode | null = null;
  private oscB: OscillatorNode | null = null;
  private gainSm = 0;
  private freqSm = 180;
  private noiseSm = 0;

  unlock(): void {
    try {
      if (!this.ctx) this.build();
      if (this.ctx && this.ctx.state === "suspended") void this.ctx.resume();
    } catch {
      /* autoplay or missing API */
    }
  }

  private build(): void {
    const Ctx = window.AudioContext;
    const ctx = new Ctx();
    const master = ctx.createGain();
    master.gain.value = 0;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 200;
    filter.Q.value = 0.65;

    const oscA = ctx.createOscillator();
    oscA.type = "sine";
    oscA.frequency.value = 48;
    const oscB = ctx.createOscillator();
    oscB.type = "triangle";
    oscB.frequency.value = 96;
    const bGain = ctx.createGain();
    bGain.gain.value = 0.18;

    const len = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const fade = 512;
    for (let i = 0; i < fade; i++) {
      const g = i / fade;
      data[i] *= g;
      data[len - 1 - i] *= g;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = "bandpass";
    noiseFilter.frequency.value = 740;
    noiseFilter.Q.value = 0.55;
    const noiseGain = ctx.createGain();
    noiseGain.gain.value = 0;

    oscA.connect(filter);
    oscB.connect(bGain);
    bGain.connect(filter);
    filter.connect(master);
    noise.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(master);
    master.connect(ctx.destination);
    oscA.start();
    oscB.start();
    noise.start();

    this.ctx = ctx;
    this.master = master;
    this.filter = filter;
    this.noiseGain = noiseGain;
    this.oscA = oscA;
    this.oscB = oscB;
  }

  update(cruise: number, boost: number, dt: number): void {
    if (!this.master || !this.filter || !this.noiseGain || !this.oscA || !this.oscB) return;
    const k = 1 - Math.exp(-dt * 6);
    const target = this.muted ? 0 : 0.016 + cruise * 0.028 + boost * 0.042;
    const freq = 160 + cruise * 380 + boost * 820;
    const noise = this.muted ? 0 : boost * 0.028;
    this.gainSm += (target - this.gainSm) * k;
    this.freqSm += (freq - this.freqSm) * k;
    this.noiseSm += (noise - this.noiseSm) * k;
    this.master.gain.value = this.gainSm;
    this.filter.frequency.value = this.freqSm;
    this.noiseGain.gain.value = this.noiseSm;
    this.oscA.frequency.value = 42 + cruise * 18 + boost * 30;
    this.oscB.frequency.value = 84 + cruise * 40 + boost * 70;
  }

  async resume(): Promise<void> {
    if (this.ctx && this.ctx.state === "suspended") {
      try {
        await this.ctx.resume();
      } catch {
        /* ignore */
      }
    }
  }

  dispose(): void {
    try {
      this.oscA?.stop();
      this.oscB?.stop();
    } catch {
      /* already stopped */
    }
    void this.ctx?.close();
    this.ctx = null;
  }
}

export class WarpEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly stage: HTMLElement;
  private readonly readout: HTMLElement;
  private readonly reduced: boolean;
  private readonly coarse: boolean;
  private readonly audio = new WarpAudio();
  private readonly timer = new Timer();
  private readonly tmp = { x: 0, y: 0, z: 0 };
  private readonly bufSize = new Vector2();
  private readonly x = new Float32Array(MAX);
  private readonly y = new Float32Array(MAX);
  private readonly z = new Float32Array(MAX);
  private readonly heads = new Float32Array(MAX * 3);
  private readonly tails = new Float32Array(MAX * 3);
  private readonly colors = new Float32Array(MAX * 3);

  private renderer: WebGLRenderer;
  private camera: PerspectiveCamera;
  private ortho: OrthographicCamera;
  private world = new Scene();
  private bgScene = new Scene();
  private streakGeo: InstancedBufferGeometry;
  private pointGeo: BufferGeometry;
  private headAttr: InstancedBufferAttribute;
  private tailAttr: InstancedBufferAttribute;
  private pointPos: BufferAttribute;
  private streakMat: ShaderMaterial;
  private pointMat: ShaderMaterial;
  private bgMat: ShaderMaterial;
  private bgGeo: PlaneGeometry;
  private raf = 0;
  private ro: ResizeObserver | null = null;

  private count = 4000;
  private aspect = 1;
  private halfFovTan = 0.7;
  private baseFov = 72;
  private cruise = 0.62;
  private cruiseTarget = 0.62;
  private boostAmt = 0;
  private pointerHold = false;
  private keyBoost = false;
  private latched = false;
  private steerX = 0;
  private steerY = 0;
  private pointerX = 0;
  private pointerY = 0;
  private keyX = 0;
  private keyY = 0;
  private touchActive = false;
  private forced = false;
  private forceX = 0;
  private forceY = 0;
  private nebulaYaw = 0;
  private nebulaPitch = 0;
  private bank = 0;
  private displayC = 0.55;
  private mood = 0;
  private moodTarget = 0;
  private readonly authority: FlightAuthority;
  private readonly landmarks = new WorldRender();
  private readonly missions: MissionController;
  private readonly onError?: (message: string) => void;
  private authoritativePose: AuthorityPose;
  private readonly autopilot = new AutopilotController(64, () => this.authoritativePose);
  private fixedAccumulator = 0;
  private pausedFrameDrawn = false;
  private inputPaused = false;
  private hot = false;
  private needsClear = true;
  private readAcc = 0;
  private readText = "";
  private frames = 0;
  private stepMs = 0;
  private drawMs = 0;
  private disposed = false;
  private probe: Probe;

  constructor(canvas: HTMLCanvasElement, opts: WarpOptions) {
    this.authority = opts.authority;
    this.missions = new MissionController(this.authority);
    this.onError = opts.onError;
    this.authoritativePose = opts.authority.pose();
    this.nebulaYaw = this.authoritativePose.heading;
    this.nebulaPitch = this.authoritativePose.pitch;
    this.canvas = canvas;
    this.stage = opts.stage;
    this.readout = opts.readout;
    this.reduced = opts.reduced;
    this.coarse = window.matchMedia("(pointer: coarse)").matches;
    this.cruise = clamp01(opts.cruise);
    this.cruiseTarget = this.cruise;
    this.audio.muted = opts.muted;
    this.count = clamp(Math.round(opts.density), 1, MAX);

    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({
        canvas,
        alpha: false,
        antialias: false,
        powerPreference: "high-performance",
        stencil: false,
        depth: true,
      });
    } catch (err) {
      opts.onError?.(err instanceof Error ? err.message : "WebGL unavailable");
      throw err;
    }
    this.renderer = renderer;
    renderer.outputColorSpace = LinearSRGBColorSpace;
    renderer.toneMapping = NoToneMapping;
    renderer.autoClear = false;
    renderer.setClearColor(0x07091a, 1);

    this.camera = new PerspectiveCamera(this.baseFov, 1, 0.08, 600);
    this.ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.ortho.position.z = 1;

    this.paintColors();

    const corners = new Float32Array([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0]);
    this.streakGeo = new InstancedBufferGeometry();
    this.streakGeo.setAttribute("position", new BufferAttribute(corners, 3));
    this.streakGeo.setIndex([0, 1, 2, 2, 1, 3]);
    this.headAttr = new InstancedBufferAttribute(this.heads, 3);
    this.tailAttr = new InstancedBufferAttribute(this.tails, 3);
    const colorAttr = new InstancedBufferAttribute(this.colors, 3);
    this.streakGeo.setAttribute("aHead", this.headAttr);
    this.streakGeo.setAttribute("aTail", this.tailAttr);
    this.streakGeo.setAttribute("aColor", colorAttr);
    this.streakGeo.instanceCount = this.count;

    this.streakMat = new ShaderMaterial({
      vertexShader: streakVert,
      fragmentShader: streakFrag,
      uniforms: {
        uThickness: { value: 1.45 },
        uResolution: { value: new Vector2(1, 1) },
        uBoost: { value: 0 },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: AdditiveBlending,
      toneMapped: false,
    });
    const streaks = new Mesh(this.streakGeo, this.streakMat);
    streaks.frustumCulled = false;
    streaks.renderOrder = 1;
    this.world.add(streaks);

    this.pointGeo = new BufferGeometry();
    this.pointPos = new BufferAttribute(this.heads, 3);
    this.pointGeo.setAttribute("position", this.pointPos);
    this.pointGeo.setAttribute("aColor", new BufferAttribute(this.colors, 3));
    this.pointGeo.setDrawRange(0, this.count);
    this.pointMat = new ShaderMaterial({
      vertexShader: pointVert,
      fragmentShader: pointFrag,
      uniforms: { uBoost: { value: 0 } },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: AdditiveBlending,
      toneMapped: false,
    });
    const points = new Points(this.pointGeo, this.pointMat);
    points.frustumCulled = false;
    points.renderOrder = 2;
    this.world.add(points);

    this.bgMat = new ShaderMaterial({
      vertexShader: bgVert,
      fragmentShader: bgFrag,
      uniforms: {
        uAlpha: { value: 0.62 },
        uYaw: { value: 0 },
        uPitch: { value: 0 },
        uBoost: { value: 0 },
        uTime: { value: 0 },
        uMood: { value: 0 },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.bgGeo = new PlaneGeometry(2, 2);
    const bg = new Mesh(this.bgGeo, this.bgMat);
    bg.frustumCulled = false;
    this.bgScene.add(bg);

    this.resize();
    for (let i = 0; i < MAX; i++) this.respawn(i, true);
    this.writeBuffers(MAX);

    this.timer.connect(document);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.stage);

    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerdown", this.onPointerDown);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerUp);
    window.addEventListener("pointerout", this.onPointerOut);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
    document.addEventListener("visibilitychange", this.onVis);
    this.canvas.addEventListener("contextmenu", this.onContext);
    this.canvas.addEventListener("touchmove", this.onTouchMove, { passive: false });

    this.probe = {
      setSteer: (x, y) => {
        this.forced = true;
        this.forceX = x;
        this.forceY = y;
      },
      releaseSteer: () => {
        this.forced = false;
      },
      setBoost: (on) => {
        this.pointerHold = on;
      },
      setCruise: (v) => {
        this.cruiseTarget = clamp01(v);
        this.cruise = this.cruiseTarget;
      },
      setLatched: (on) => {
        this.latched = on;
      },
      getHeading: () => this.nebulaYaw,
      getPitch: () => this.nebulaPitch,
      getBank: () => this.bank,
      getWarp: () => this.displayC,
      getStars: () => this.count,
      getSteer: () => this.steerX,
      getFrames: () => this.frames,
      getTiming: () => ({ step: this.stepMs, draw: this.drawMs }),
    };
    window.__warp = this.probe;
  }

  start(): void {
    this.timer.reset();
    this.raf = requestAnimationFrame(this.loop);
  }

  setCruise(v: number): void {
    this.cruiseTarget = clamp01(v);
  }

  setDensity(count: number): void {
    this.count = clamp(Math.round(count), 1, MAX);
    this.streakGeo.instanceCount = this.count;
    this.pointGeo.setDrawRange(0, this.count);
  }

  setLatchedBoost(on: boolean): void {
    this.latched = on;
  }

  setMuted(on: boolean): void {
    this.audio.muted = on;
    if (!on) this.audio.unlock();
  }

  unlockAudio(): void {
    this.audio.unlock();
  }

  setMood(mood: "amber" | "ice" | "violet"): void {
    this.moodTarget = mood === "ice" ? 1 : mood === "violet" ? 2 : 0;
  }

  getMood(): "amber" | "ice" | "violet" {
    if (this.moodTarget > 1.5) return "violet";
    if (this.moodTarget > 0.5) return "ice";
    return "amber";
  }

  getPose(): { yaw: number; pitch: number; warp: number } {
    return { yaw: this.nebulaYaw, pitch: this.nebulaPitch, warp: this.displayC };
  }

  getAuthority(): AuthorityPose {
    return structuredClone(this.authoritativePose);
  }

  private simulationSeconds(): number {
    return (this.authoritativePose.tick - 1) / 60;
  }

  getHeading(): number {
    return this.nebulaYaw;
  }

  getWarp(): number {
    return this.displayC;
  }

  /** Yields as soon as the pilot steers and resolves with a final motion receipt. */
  setPlanPaused(on: boolean): void {
    this.missions.pause(on);
    this.pausedFrameDrawn = false;
    this.fixedAccumulator = 0;
    this.setInputPaused(on);
  }

  getScene(): SceneView | null {
    return this.authority.scene();
  }
  setScene(config: SceneConfig | null): SceneView | null {
    this.missions.interrupt("World changed");
    const result = this.authority.installScene(config);
    this.stage.dataset.worldActive = String(Boolean(result));
    this.pausedFrameDrawn = false;
    this.stage.dataset.flightBlocked = "false";
    this.saveWorldState();
    return result;
  }
  saveWorldState() {
    try {
      saveWorld(this.authority.saveSnapshot());
    } catch {
      /* local persistence unavailable */
    }
  }

  previewPlan(spec: PreviewSpec): PreviewTicket {
    return this.missions.preview(spec);
  }

  confirmPlan(id: string): Promise<ExactMissionReceipt> {
    const result = this.missions.commit(id);
    this.inputPaused = false;
    this.fixedAccumulator = 0;
    return result;
  }

  setAutopilot(x: number, y: number, seconds: number): AutopilotHandle {
    if (this.missions.paused) throw Error("A local preview is awaiting approval");
    this.missions.interrupt("Autopilot superseded the exact mission");
    return this.autopilot.schedule(x, y, seconds, this.simulationSeconds());
  }

  releaseAutopilot(): AutopilotReceipt | null {
    this.missions.interrupt("Released");
    return this.autopilot.release(this.simulationSeconds());
  }

  getAutopilotReceipt(id: string): AutopilotReceipt | null {
    return this.autopilot.receipt(id);
  }

  setInputPaused(on: boolean): void {
    this.inputPaused = on;
    if (!on) return;
    this.missions.interrupt("Flight input paused");
    this.pointerX = 0;
    this.pointerY = 0;
    this.keyX = 0;
    this.keyY = 0;
    this.pointerHold = false;
    this.keyBoost = false;
    this.autopilot.release(this.simulationSeconds(), "An overlay paused flight input.");
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.saveWorldState();
    this.landmarks.dispose();
    this.missions.interrupt("Disposed");
    cancelAnimationFrame(this.raf);
    this.ro?.disconnect();
    this.autopilot.dispose(this.simulationSeconds());
    this.timer.dispose();
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerdown", this.onPointerDown);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
    window.removeEventListener("pointerout", this.onPointerOut);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    document.removeEventListener("visibilitychange", this.onVis);
    this.canvas.removeEventListener("contextmenu", this.onContext);
    this.canvas.removeEventListener("touchmove", this.onTouchMove);
    if (window.__warp === this.probe) delete window.__warp;
    this.streakGeo.dispose();
    this.pointGeo.dispose();
    this.bgGeo.dispose();
    this.streakMat.dispose();
    this.pointMat.dispose();
    this.bgMat.dispose();
    this.renderer.dispose();
    this.audio.dispose();
  }

  private paintColors(): void {
    for (let i = 0; i < MAX; i++) {
      const h = hash(i);
      const i3 = i * 3;
      if (h < 0.07) {
        this.colors[i3] = 1;
        this.colors[i3 + 1] = 0.7;
        this.colors[i3 + 2] = 0.36;
      } else if (h < 0.2) {
        this.colors[i3] = 0.58;
        this.colors[i3 + 1] = 0.74;
        this.colors[i3 + 2] = 1;
      } else if (h > 0.975) {
        this.colors[i3] = 1.45;
        this.colors[i3 + 1] = 1.42;
        this.colors[i3 + 2] = 1.5;
      } else {
        this.colors[i3] = 0.8;
        this.colors[i3 + 1] = 0.86;
        this.colors[i3 + 2] = 1;
      }
    }
  }

  private respawn(i: number, scatter: boolean): void {
    const depth = scatter
      ? NEAR + 2 + Math.random() * (FAR - NEAR - 2)
      : FAR * (0.86 + Math.random() * 0.14);
    const halfH = this.halfFovTan * depth;
    const halfW = halfH * Math.max(this.aspect, 0.5);
    const a = Math.random() * Math.PI * 2;
    const rad = Math.sqrt(Math.random());
    this.x[i] = Math.cos(a) * rad * halfW * 0.94;
    this.y[i] = Math.sin(a) * rad * halfH * 0.94;
    this.z[i] = -depth;
  }

  private writeBuffers(n: number): void {
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      const X = this.x[i];
      const Y = this.y[i];
      const Z = this.z[i];
      this.heads[i3] = X;
      this.heads[i3 + 1] = Y;
      this.heads[i3 + 2] = Z;
      this.tails[i3] = X;
      this.tails[i3 + 1] = Y;
      this.tails[i3 + 2] = Z - 0.15;
    }
    this.headAttr.needsUpdate = true;
    this.tailAttr.needsUpdate = true;
    this.pointPos.needsUpdate = true;
  }

  private resize = (): void => {
    const w = this.stage.clientWidth;
    const h = this.stage.clientHeight;
    if (w < 2 || h < 2) return;
    const dprCap = this.coarse ? 1.5 : 1.75;
    const dpr = Math.min(window.devicePixelRatio || 1, dprCap);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.aspect = w / Math.max(h, 1);
    this.camera.aspect = this.aspect;
    this.camera.updateProjectionMatrix();
    this.halfFovTan = Math.tan((this.camera.fov * Math.PI) / 360);
    const buf = this.renderer.getDrawingBufferSize(this.bufSize);
    this.streakMat.uniforms.uResolution.value.set(buf.x, buf.y);
    this.needsClear = true;
  };

  private loop = (now: number): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    this.timer.update(now);
    let dt = this.timer.getDelta();
    if (dt > 0.05) dt = 0.05;
    if (dt <= 0) return;
    const a = performance.now();
    if (this.missions.paused) {
      this.fixedAccumulator = 0;
      if (!this.pausedFrameDrawn || this.needsClear) {
        this.draw();
        this.pausedFrameDrawn = true;
      }
      return;
    }
    this.pausedFrameDrawn = false;
    this.fixedAccumulator += dt;
    try {
      while (this.fixedAccumulator >= 1 / 60) {
        this.step(1 / 60);
        this.fixedAccumulator -= 1 / 60;
      }
    } catch (error) {
      this.autopilot.interrupt(this.simulationSeconds(), "Rust authority rejected flight");
      this.dispose();
      this.onError?.(error instanceof Error ? error.message : "Rust authority stopped");
      return;
    }
    const b = performance.now();
    this.draw();
    this.stepMs = b - a;
    this.drawMs = performance.now() - b;
    this.frames += 1;
  };

  private step(dt: number): void {
    let tx = this.pointerX + this.keyX;
    let ty = this.pointerY + this.keyY;
    const user =
      Math.abs(this.pointerX) + Math.abs(this.pointerY) + Math.abs(this.keyX) + Math.abs(this.keyY);
    const elapsed = this.simulationSeconds();
    if (user >= 0.08 || this.forced || this.pointerHold || this.keyBoost)
      this.missions.interrupt("Pilot input");
    if (user >= 0.08 || this.forced) this.autopilot.interrupt(elapsed);
    const automatic = !this.forced && user < 0.08 ? this.autopilot.sample(elapsed) : null;
    if (automatic) {
      tx = automatic.x;
      ty = automatic.y;
    }
    if (this.forced) {
      tx = this.forceX;
      ty = this.forceY;
    }
    tx = clamp(tx, -1, 1);
    ty = clamp(ty, -1, 1);
    const steerK = 1 - Math.exp(-dt * 8);
    this.steerX += (tx - this.steerX) * steerK;
    this.steerY += (ty - this.steerY) * steerK;

    const exactLeg = this.missions.currentLeg();
    if (exactLeg) this.setMood(exactLeg.mood);
    const boostTarget = exactLeg
      ? Number(exactLeg.boost)
      : this.pointerHold || this.keyBoost || this.latched
        ? 1
        : 0;
    const boostK = 1 - Math.exp(-dt * (boostTarget > this.boostAmt ? 6 : 2.8));
    this.boostAmt += (boostTarget - this.boostAmt) * boostK;

    const cruiseK = 1 - Math.exp(-dt * 5);
    this.cruise += (this.cruiseTarget - this.cruise) * cruiseK;
    this.mood += (this.moodTarget - this.mood) * (1 - Math.exp(-dt * 1.4));
    const cruise = this.cruise;
    const boost = this.boostAmt;

    const shaped = 0.06 + Math.pow(cruise, 1.35) * 0.94;
    this.displayC = shaped * (1 + boost * 2.45);
    const worldSpeed = 16 + shaped * 155 * (1 + boost * 2.65);
    const turn = (0.4 + cruise * 0.62) * (1 + boost * 0.28);
    const before = this.authoritativePose;
    const after =
      this.missions.advance() ??
      this.authority.step(
        this.steerX * turn * dt,
        this.steerY * turn * 0.82 * dt,
        worldSpeed,
        boostTarget === 1,
      );
    this.authoritativePose = after;
    if (after.tick === before.tick) {
      this.stage.dataset.flightBlocked = "true";
      this.autopilot.interrupt(elapsed, "Collision prevented movement");
      this.missions.interrupt("Collision prevented movement");
      return;
    }
    this.stage.dataset.flightBlocked = "false";
    const yaw = Math.atan2(
      Math.sin(after.heading - before.heading),
      Math.cos(after.heading - before.heading),
    );
    const pitchUp = after.pitch - before.pitch;
    this.nebulaYaw += yaw;
    this.nebulaPitch = after.pitch;
    // Translate the accepted world-space displacement into the previous camera frame.
    const delta = after.position.map((p, i) => (p - before.position[i]) / 1024);
    const h = before.heading,
      p = before.pitch;
    const side = delta[0] * Math.cos(h) + delta[2] * Math.sin(h);
    const lift =
      -delta[0] * Math.sin(h) * Math.sin(p) +
      delta[1] * Math.cos(p) +
      delta[2] * Math.cos(h) * Math.sin(p);
    const advance =
      delta[0] * Math.sin(h) * Math.cos(p) +
      delta[1] * Math.sin(p) -
      delta[2] * Math.cos(h) * Math.cos(p);
    const cosYaw = Math.cos(yaw);
    const sinYaw = Math.sin(yaw);
    const cosPitch = Math.cos(pitchUp);
    const sinPitch = Math.sin(pitchUp);

    const trailSeconds =
      (this.reduced ? 0.014 : 0.026) + cruise * 0.03 + boost * (this.reduced ? 0.018 : 0.072);

    const fovTan = this.halfFovTan;
    const aspect = Math.max(this.aspect, 0.5);
    const n = MAX;

    for (let i = 0; i < n; i++) {
      const px = this.x[i];
      const py = this.y[i];
      const pz = this.z[i];
      integrate(px - side, py - lift, pz, advance, cosYaw, sinYaw, cosPitch, sinPitch, this.tmp);
      let X = this.tmp.x;
      let Y = this.tmp.y;
      let Z = this.tmp.z;
      let depth = -Z;
      let recycled = false;

      if (depth < NEAR || depth > FAR) {
        this.respawn(i, false);
        recycled = true;
      } else {
        const halfH = fovTan * depth;
        const halfW = halfH * aspect;
        if (Math.abs(X) > halfW * 1.3 || Math.abs(Y) > halfH * 1.3) {
          this.respawn(i, true);
          recycled = true;
        } else {
          this.x[i] = X;
          this.y[i] = Y;
          this.z[i] = Z;
        }
      }

      if (recycled) {
        X = this.x[i];
        Y = this.y[i];
        Z = this.z[i];
        depth = -Z;
      }

      const i3 = i * 3;
      this.heads[i3] = X;
      this.heads[i3 + 1] = Y;
      this.heads[i3 + 2] = Z;

      if (recycled) {
        this.tails[i3] = X;
        this.tails[i3 + 1] = Y;
        this.tails[i3 + 2] = Z - 0.12;
      } else {
        const dx = X - px;
        const dy = Y - py;
        const dz = Z - pz;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
        const trailLen = Math.max(0.07, Math.min(worldSpeed * trailSeconds, depth * 0.55));
        const s = trailLen / dist;
        let tX = X - dx * s;
        let tY = Y - dy * s;
        let tZ = Z - dz * s;
        if (tZ > -0.9) {
          tX = X;
          tY = Y;
          tZ = Z - 0.12;
        }
        this.tails[i3] = tX;
        this.tails[i3 + 1] = tY;
        this.tails[i3 + 2] = tZ;
      }
    }

    this.headAttr.needsUpdate = true;
    this.tailAttr.needsUpdate = true;
    this.pointPos.needsUpdate = true;

    const targetFov = this.baseFov + (this.reduced ? 0 : boost * 14);
    if (Math.abs(this.camera.fov - targetFov) > 0.03) {
      this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-dt * 4));
      this.camera.updateProjectionMatrix();
      this.halfFovTan = Math.tan((this.camera.fov * Math.PI) / 360);
    }

    const targetBank = -this.steerX * (0.28 + boost * 0.1);
    this.bank += (targetBank - this.bank) * (1 - Math.exp(-dt * 4.5));
    this.camera.rotation.z = this.bank;

    if (!this.reduced && boost > 0.04) {
      const mag = boost * 0.01;
      const t = this.timer.getElapsed();
      this.camera.position.x = Math.sin(t * 37) * mag;
      this.camera.position.y = Math.sin(t * 29) * mag * 0.6;
    } else {
      this.camera.position.x = 0;
      this.camera.position.y = 0;
    }

    const fade = (this.reduced ? 0.8 : 0.58) - boost * (this.reduced ? 0.06 : 0.24);
    this.bgMat.uniforms.uAlpha.value = fade;
    this.bgMat.uniforms.uYaw.value = this.nebulaYaw;
    this.bgMat.uniforms.uPitch.value = this.nebulaPitch;
    this.bgMat.uniforms.uBoost.value = boost;
    this.bgMat.uniforms.uTime.value = this.timer.getElapsed();
    this.bgMat.uniforms.uMood.value = this.mood;
    this.streakMat.uniforms.uBoost.value = boost;
    this.pointMat.uniforms.uBoost.value = boost;

    this.audio.update(cruise, boost, dt);

    const hot = boost > 0.38;
    if (hot !== this.hot) {
      this.hot = hot;
      this.stage.classList.toggle("is-boost", hot);
    }

    this.readAcc += dt;
    if (this.readAcc >= 0.08) {
      this.readAcc = 0;
      const text = this.displayC.toFixed(2);
      if (text !== this.readText) {
        this.readText = text;
        this.readout.textContent = text;
      }
    }
  }

  private draw(): void {
    if (this.needsClear) {
      this.renderer.clear();
      this.needsClear = false;
    }
    this.renderer.render(this.bgScene, this.ortho);
    this.renderer.render(this.world, this.camera);
    const scene = this.authority.scene();
    this.landmarks.update(scene, this.authoritativePose);
    if (scene) {
      this.renderer.clearDepth();
      this.renderer.render(this.landmarks.scene, this.camera);
    }
  }

  private inUi(target: EventTarget | null): boolean {
    return target instanceof Element && Boolean(target.closest("[data-ui]"));
  }

  private setPointer(cx: number, cy: number): void {
    const r = this.stage.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const nx = ((cx - r.left) / r.width) * 2 - 1;
    const ny = -(((cy - r.top) / r.height) * 2 - 1);
    this.pointerX = shapeAxis(clamp(nx, -1, 1));
    this.pointerY = shapeAxis(clamp(ny, -1, 1));
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (this.inputPaused) return;
    if (this.inUi(e.target)) {
      if (!this.touchActive) {
        this.pointerX = 0;
        this.pointerY = 0;
      }
      return;
    }
    if (e.pointerType === "touch" && !this.touchActive) return;
    this.setPointer(e.clientX, e.clientY);
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (this.inputPaused || this.inUi(e.target)) return;
    this.audio.unlock();
    if (e.pointerType === "touch") {
      this.touchActive = true;
    } else if (e.button === 0) {
      this.pointerHold = true;
    }
    this.setPointer(e.clientX, e.clientY);
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.pointerType === "touch") {
      this.touchActive = false;
      this.pointerX = 0;
      this.pointerY = 0;
    }
    this.pointerHold = false;
  };

  private onPointerOut = (e: PointerEvent): void => {
    if (e.relatedTarget) return;
    if (this.touchActive) return;
    this.pointerX = 0;
    this.pointerY = 0;
    this.pointerHold = false;
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.inputPaused) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (tag === "BUTTON" && (e.code === "Space" || e.code === "Enter")) return;
    if (e.code === "ArrowLeft") this.keyX = -1;
    else if (e.code === "ArrowRight") this.keyX = 1;
    else if (e.code === "ArrowUp") this.keyY = 1;
    else if (e.code === "ArrowDown") this.keyY = -1;
    else if (e.code === "Space") this.keyBoost = true;
    else return;
    e.preventDefault();
    this.audio.unlock();
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (e.code === "ArrowLeft" && this.keyX < 0) this.keyX = 0;
    else if (e.code === "ArrowRight" && this.keyX > 0) this.keyX = 0;
    else if (e.code === "ArrowUp" && this.keyY > 0) this.keyY = 0;
    else if (e.code === "ArrowDown" && this.keyY < 0) this.keyY = 0;
    else if (e.code === "Space") this.keyBoost = false;
  };

  private onBlur = (): void => {
    this.keyX = 0;
    this.keyY = 0;
    this.pointerHold = false;
    this.keyBoost = false;
    this.touchActive = false;
  };

  private onVis = (): void => {
    if (document.hidden) {
      this.autopilot.interrupt(this.simulationSeconds(), "The page was hidden.");
      this.missions.interrupt("The page was hidden.");
      this.onBlur();
    } else {
      this.needsClear = true;
      this.timer.reset();
      void this.audio.resume();
    }
  };

  private onContext = (e: Event): void => {
    e.preventDefault();
  };

  private onTouchMove = (e: TouchEvent): void => {
    if (e.cancelable) e.preventDefault();
  };
}
