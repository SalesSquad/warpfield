import * as THREE from "three";
import {
  Stage,
  decodeVerifiedPackage,
  createWasmSim,
  type ResidentSnapshot,
  type ResidentSim,
} from "../../../vendor/omnigenesis/runtime/bridge.js";
import { type AtlasAssets, type Vec3, toMeters } from "./assets";
import { AtlasFlight, type MissionPreview, type MissionReceipt } from "./authority";
import { ResidentTimeline } from "./timeline";
import { ResidentProjection } from "./projection";
import type { ResidentForecast } from "./resident-futures";
import type { SurveyForecast, SurveyInput } from "./survey-futures";
import type { ForecastRequest, ForecastResponse } from "./resident-futures.worker";
export type { ResidentSnapshot };
const AIR_VIEW = { eye: [70, 82, 106] as Vec3, target: [0, 14, 0] as Vec3, fov: 36 };
function disposeStage(stage: Stage) {
  stage.controls.dispose();
  stage.post.dispose();
  const geometries = new Set<THREE.BufferGeometry>(),
    materials = new Set<THREE.Material>(),
    textures = new Set<THREE.Texture>();
  stage.scene.traverse((o) => {
    if (o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.Points) {
      geometries.add(o.geometry);
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        materials.add(m);
        for (const v of Object.values(m)) if (v instanceof THREE.Texture) textures.add(v);
        if (m instanceof THREE.ShaderMaterial)
          for (const u of Object.values(m.uniforms))
            if (u.value instanceof THREE.Texture) textures.add(u.value);
      }
    }
  });
  geometries.forEach((x) => x.dispose());
  materials.forEach((x) => x.dispose());
  textures.forEach((x) => x.dispose());
  stage.renderer.dispose();
  stage.renderer.forceContextLoss();
}
export class AtlasView {
  readonly stage: Stage;
  private readonly sim: ResidentSim | null;
  readonly timeline: ResidentTimeline | null;
  readonly assets: AtlasAssets;
  readonly flight: AtlasFlight;
  private marker: THREE.Group;
  private route: THREE.Line;
  private readonly dropLines: THREE.LineSegments;
  private snapshotValue: ResidentSnapshot | null;
  private readonly projection: ResidentProjection<ResidentSnapshot> | null;
  private sceneDirty = false;
  private stopForecast: (() => void) | null = null;
  private forecastWorker: Worker | null = null;
  private capturedSurvey: SurveyInput | null = null;
  private fixedResident = 0;
  private fixedFlight = 0;
  private last = 0;
  private frame = 0;
  private disposed = false;
  private frameNo = 0;
  private lost = false;
  private onResize: ResizeObserver;
  private lostHandler: (event: Event) => void;
  private visibilityHandler: () => void;
  private viewMode = "world";
  private playbackRate = 1;
  private fallback: ResidentSnapshot = {
    tick: 0,
    agents: [],
    time: { sun_dir: [0.6, 0.8, 0.3], sun_color: [1, 0.94, 0.86], ambient: [0.42, 0.48, 0.56] },
    weather: { cloud: 0.1, wind: [0, 0] },
    village: { population: 0, wood: 0, food: 0 },
    plants: [],
    builds: [],
    events: [],
  };
  private constructor(
    stage: Stage,
    sim: ResidentSim | null,
    assets: AtlasAssets,
    flight: AtlasFlight,
    canvas: HTMLCanvasElement,
    timeline: ResidentTimeline | null,
  ) {
    this.stage = stage;
    this.sim = sim;
    this.timeline = timeline;
    this.assets = assets;
    this.flight = flight;
    this.projection = sim ? new ResidentProjection(sim) : null;
    this.snapshotValue = this.projection?.read().snapshot ?? null;
    this.marker = new THREE.Group();
    const hull = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.85),
      new THREE.MeshBasicMaterial({ color: 0xe9f9ff }),
    );
    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(1.3, 0.055, 8, 36).rotateX(Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x79dce4 }),
    );
    this.marker.add(hull, rim);
    this.marker.name = "Warpfield verified survey beacon";
    stage.scene.add(this.marker);
    this.route = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0x8be4dd, transparent: true, opacity: 0.88 }),
    );
    this.dropLines = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0xf0cd91, transparent: true, opacity: 0.5 }),
    );
    stage.scene.add(this.route, this.dropLines);
    this.onResize = new ResizeObserver(() => stage.resize());
    this.onResize.observe(canvas);
    this.lostHandler = (e) => {
      e.preventDefault();
      this.lost = true;
    };
    canvas.addEventListener("webglcontextlost", this.lostHandler);
    this.visibilityHandler = () => {
      this.last = 0;
      this.fixedFlight = 0;
      this.fixedResident = 0;
    };
    document.addEventListener("visibilitychange", this.visibilityHandler);
    const gl = stage.renderer.getContext(),
      debug = gl.getExtension("WEBGL_debug_renderer_info");
    const gpu = debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : "";
    stage.setTier(
      innerWidth < 740 || /swiftshader|llvmpipe|software/i.test(gpu) ? "low" : "medium",
    );
    this.setCamera("hero_wide");
    this.updateMarker();
    if (this.snapshotValue) {
      stage.world.updateDynamic(this.snapshotValue);
      stage.world.updatePuppets(this.snapshotValue.agents, (a) => a.look ?? 0);
    }
  }
  static async create(
    canvas: HTMLCanvasElement,
    assets: AtlasAssets,
    flight: AtlasFlight,
    residentHistory?: unknown,
  ) {
    const pkg = await decodeVerifiedPackage(assets, "");
    // No fallback to a stub simulation. The original source adapter accepts only verified bytes.
    const sim = assets.residentBytes
      ? await createWasmSim(pkg, { verifiedBytes: assets.residentBytes, seed: assets.world.seed })
      : null;
    const timeline = sim
      ? new ResidentTimeline(sim, assets.destinations, flight.history().length)
      : null;
    if (residentHistory !== undefined) {
      if (!timeline) throw Error("Saved resident runtime unavailable");
      timeline.restore(residentHistory, flight.history());
    }
    const stage = new Stage(canvas, pkg);
    try {
      return new AtlasView(stage, sim, assets, flight, canvas, timeline);
    } catch (e) {
      disposeStage(stage);
      throw e;
    }
  }
  get snapshot() {
    return this.snapshotValue;
  }
  setCamera(name: string) {
    this.viewMode = name;
    if (name === "aerial" || name === "follow") this.stage.setView(AIR_VIEW);
    else {
      const camera =
        this.assets.world.cameras.find((x) => x.name === name) ?? this.assets.world.cameras[0];
      if (camera) this.stage.setView(camera);
    }
  }
  setTier(t: "low" | "medium" | "high") {
    this.stage.setTier(t);
    this.sceneDirty = true;
  }
  setPlaybackRate(rate: number) {
    if (rate !== 1 && rate !== 4) throw Error("Unsupported playback rate");
    this.playbackRate = rate;
  }
  private updateMarker() {
    const p = toMeters(this.flight.pose().position);
    this.marker.position.fromArray(p);
    if (this.viewMode === "follow") {
      const delta = this.marker.position.clone().sub(this.stage.controls.target);
      this.stage.controls.target.addScaledVector(delta, 0.12);
      this.stage.camera.position.addScaledVector(delta, 0.12);
    }
  }
  showPlan(p: MissionPreview | null) {
    this.route.geometry.dispose();
    this.route.geometry = new THREE.BufferGeometry();
    this.dropLines.geometry.dispose();
    this.dropLines.geometry = new THREE.BufferGeometry();
    if (!p) return;
    // Every point comes from the actual authority preview; no visual interpolation of physics.
    this.route.geometry.setFromPoints(p.points.map((q) => new THREE.Vector3(...toMeters(q))));
    const lines: THREE.Vector3[] = [];
    for (const v of p.visits) {
      const d = this.assets.destinations.find((q) => q.id === v.id)!;
      lines.push(new THREE.Vector3(...toMeters(d.position)), new THREE.Vector3(...d.poi.pos));
    }
    this.dropLines.geometry.setFromPoints(lines);
    if (this.viewMode !== "follow") this.setCamera("aerial");
  }
  private refreshProjection() {
    if (!this.projection) return;
    const frame = this.projection.read();
    this.snapshotValue = frame.snapshot;
    this.sceneDirty ||= frame.changed;
  }
  async previewResident(agent: number, poiId: string, adaptive = false): Promise<ResidentForecast> {
    if (!this.sim || !this.timeline || this.flight.running || this.disposed)
      throw Error("Resident forecast unavailable");
    const destination = this.assets.destinations.find((d) => d.id === poiId);
    if (
      !destination ||
      !this.sim.snapshot().agents.some((a) => a.id === agent && a.kind === "villager")
    )
      throw Error("Choose a resident and destination");
    if (this.timeline.history().some((t) => t.agent === agent && t.status === "traveling"))
      throw Error("Resident already has an active assignment");
    const root = {
      bytes: this.sim.save().slice(),
      tick: this.sim.tickCount(),
      hash: this.sim.hash(),
    };
    const forecast = await this.requestForecast({
      kind: "resident",
      adaptive,
      root,
      agent,
      destination: { id: poiId, pos: destination.poi.pos },
    });
    if (!("alternatives" in forecast) || !("agent" in forecast))
      throw Error("Resident forecast response mismatch");
    return forecast;
  }
  async previewSurvey(
    plan: MissionPreview,
    delays: number[] = [0, 120, 240],
    sameCapture = false,
  ): Promise<SurveyForecast> {
    if (
      !this.sim ||
      !this.timeline ||
      this.flight.running ||
      this.disposed ||
      this.flight.pose().digest !== plan.start
    )
      throw Error("Joint forecast unavailable or stale flight");
    const { id, visits, start, end, ticks, arrivals } = plan;
    const binding = structuredClone({ id, visits, start, end, ticks, arrivals });
    let input: SurveyInput;
    if (sameCapture) {
      const prior = this.capturedSurvey;
      if (!prior || JSON.stringify(prior.plan) !== JSON.stringify(binding))
        throw Error("Captured survey no longer available");
      input = { ...prior, delays: [...delays] };
    } else {
      const root = {
        bytes: this.sim.save().slice(),
        tick: this.sim.tickCount(),
        hash: this.sim.hash(),
      };
      input = {
        root,
        journal: this.timeline.serialize(),
        flightHistory: this.flight.serialize(),
        plan: binding,
        delays: [...delays],
        flightBytes: this.assets.flightBytes,
        pack: this.assets.pack,
      };
    }
    const forecast = await this.requestForecast({ kind: "survey", input });
    if (
      !("planId" in forecast) ||
      forecast.planId !== plan.id ||
      forecast.flightEnd !== plan.end ||
      forecast.rootTick !== input.root.tick ||
      forecast.rootHash !== input.root.hash ||
      forecast.alternatives.length !== delays.length ||
      forecast.alternatives.some((a, i) => a.delayTicks !== delays[i])
    )
      throw Error("Joint forecast response mismatch");
    this.capturedSurvey = input;
    return forecast;
  }
  private requestForecast(request: ForecastRequest): Promise<ResidentForecast | SurveyForecast> {
    if (this.stopForecast) throw Error("Forecast already running");
    const existing = this.forecastWorker;
    const worker =
      existing ??
      new Worker(new URL("./resident-futures.worker.ts", import.meta.url), { type: "module" });
    this.forecastWorker = worker;
    if (!existing)
      request.assets = {
        world: this.assets.world,
        worldText: this.assets.worldText,
        gridBytes: this.assets.gridBytes,
        residentBytes: this.assets.residentBytes,
      };
    return new Promise<ResidentForecast | SurveyForecast>((resolve, reject) => {
      const finish = (keep: boolean) => {
        clearTimeout(timer);
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        if (!keep) {
          worker.terminate();
          this.forecastWorker = null;
        }
        this.stopForecast = null;
      };
      const cancel = (reason: string) => {
        finish(false);
        reject(Error(reason));
      };
      const timer = setTimeout(
        () => cancel("Forecast deadline exceeded"),
        request.kind === "survey" ? 30000 : 15000,
      );
      this.stopForecast = () => cancel("Forecast cancelled");
      worker.onmessage = ({ data }: MessageEvent<ForecastResponse>) => {
        if (data.ok && data.kind !== request.kind) {
          cancel("Forecast response kind mismatch");
          return;
        }
        finish(data.ok);
        if (data.ok) resolve(data.forecast);
        else reject(Error(data.error));
      };
      worker.onerror = () => cancel("Forecast worker unavailable");
      worker.onmessageerror = () => cancel("Forecast response invalid");
      try {
        worker.postMessage(request);
      } catch {
        cancel("Forecast input unavailable");
      }
    });
  }
  callResident(agent: number, poiId: string) {
    if (!this.timeline || !this.sim || this.flight.running)
      throw Error("Resident runtime unavailable or flight in progress");
    this.projection?.invalidate();
    const result = this.timeline.call(agent, poiId);
    this.refreshProjection();
    return result;
  }
  dispatchSurvey(missionId: string) {
    if (!this.timeline || !this.sim || this.flight.running)
      throw Error("Resident runtime unavailable");
    const r = this.flight.history().find((r) => r.id === missionId);
    if (!r) throw Error("Unknown accepted survey");
    this.projection?.invalidate();
    const result = this.timeline.dispatchSurvey(r);
    this.refreshProjection();
    return result;
  }
  approve(p: MissionPreview) {
    this.timeline?.validateFlight(p);
    this.flight.approve(p.id);
    this.timeline?.startFlight(p);
    this.fixedResident = 0;
  }
  private recordFlight(r: MissionReceipt) {
    if (this.timeline) {
      this.timeline.endFlight(r);
      this.flight.annotateResident(r, this.timeline.tick, this.timeline.hash);
    }
    return r;
  }
  cancelFlight() {
    const r = this.flight.cancel();
    return r ? this.recordFlight(r) : null;
  }
  serialize() {
    const value = JSON.parse(this.flight.serialize());
    if (this.timeline) value.residentTimeline = this.timeline.serialize();
    return JSON.stringify(value);
  }
  start(
    onUpdate: () => void,
    onTerminal: (r: NonNullable<ReturnType<AtlasFlight["advance"]>>) => void,
    onFault: (e: unknown) => void,
  ) {
    const draw = (now: number) => {
      if (this.disposed) return;
      try {
        if (this.lost) throw Error("WebGL context lost");
        if (document.hidden) {
          this.last = 0;
          this.frame = requestAnimationFrame(draw);
          return;
        }
        const dt = this.last ? Math.min(0.5, Math.max(0, (now - this.last) / 1000)) : 0;
        this.last = now;
        this.fixedFlight += dt * 60 * this.playbackRate;
        const steps = Math.floor(this.fixedFlight);
        this.fixedFlight -= steps;
        const wasFlying = this.flight.running;
        let terminal: MissionReceipt | null = null;
        if (wasFlying && steps) {
          const before = this.flight.pose().tick;
          terminal = this.flight.advance(steps);
          this.timeline?.flightTicks(this.flight.pose().tick - before);
        }
        if (this.timeline && this.sim) {
          if (wasFlying) this.fixedResident = 0;
          else {
            this.fixedResident += dt * 30;
            const n = Math.floor(this.fixedResident);
            this.fixedResident -= n;
            if (n) this.timeline.idle(n);
          }
          this.refreshProjection();
          if (this.sceneDirty && this.snapshotValue) {
            this.stage.world.updateDynamic(this.snapshotValue);
            this.stage.world.updatePuppets(this.snapshotValue.agents, (a) => a.look ?? 0);
            this.sceneDirty = false;
          }
        }
        if (terminal) onTerminal(this.recordFlight(terminal));
        this.updateMarker();
        this.stage.controls.update();
        const snap = this.snapshotValue ?? this.fallback;
        this.stage.applyEnv(snap, snap.tick / 30);
        this.stage.render(snap.tick / 30);
        this.frameNo++;
        if (this.frameNo % 4 === 0) onUpdate();
        this.frame = requestAnimationFrame(draw);
      } catch (e) {
        try {
          if (this.flight.running) this.cancelFlight();
        } catch {
          /* Fail closed. */
        }
        onFault(e);
      }
    };
    this.frame = requestAnimationFrame(draw);
  }
  metrics() {
    return {
      frames: this.frameNo,
      drawCalls: this.stage.renderer.info.render.calls,
      triangles: this.stage.renderer.info.render.triangles,
      libraryDrawn: this.stage.world.libraryDrawCount(),
      instances: this.stage.world.stats.instances,
    };
  }
  dispose() {
    this.disposed = true;
    this.capturedSurvey = null;
    this.stopForecast?.();
    this.forecastWorker?.terminate();
    this.forecastWorker = null;
    cancelAnimationFrame(this.frame);
    this.onResize.disconnect();
    this.stage.renderer.domElement.removeEventListener("webglcontextlost", this.lostHandler);
    document.removeEventListener("visibilitychange", this.visibilityHandler);
    disposeStage(this.stage);
  }
}
