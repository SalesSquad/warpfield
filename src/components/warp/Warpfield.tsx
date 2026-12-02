import {
  useEffect,
  useRef,
  useState,
  useCallback,
  type CSSProperties,
  type FormEvent,
} from "react";
import { Volume2, VolumeX, Zap } from "lucide-react";
import { FlightAuthority, type AuthorityPose } from "@/lib/authority/runtime";
import authorityUrl from "@/lib/authority/warp_core.wasm?url";
import { requestClearance, writeFlightLog, speakLocally } from "@/lib/clearance";
import { isGrokEmbedderOrigin } from "@/lib/preview-embedder-origin";
import { AgentGateway, type AgentExecutionContext } from "@/agent/gateway";
import {
  AGENT_DESCRIPTOR,
  PROTOCOL,
  PROTOCOL_V2,
  parseCommand,
  type AgentCommand,
  type AgentMotionReceipt,
  type AgentPose,
  type AgentResult,
} from "@/agent/protocol";
import { AgentSheet } from "./AgentSheet";
import { PlanSheet } from "./PlanSheet";
import {
  loadWorld,
  saveWorld,
  retainSkill,
  DESTINATIONS,
  type SceneConfig,
  type SceneView,
} from "@/lib/world/program";
import type {
  PreviewSpec,
  PreviewTicket,
  ExactMissionReceipt,
} from "@/lib/authority/preview-types";
import { ChartSheet } from "./ChartSheet";
import { FlightRecorder, type Mood } from "./chart";
import { starCount } from "./motion";

const KEY = "warpfield-settings-v1";

type Settings = { speed: number; density: number; muted: boolean };

const DEFAULTS: Settings = { speed: 0.62, density: 0.5, muted: false };

type Engine = {
  setCruise: (v: number) => void;
  setDensity: (n: number) => void;
  setLatchedBoost: (on: boolean) => void;
  setMuted: (on: boolean) => void;
  setMood: (mood: Mood) => void;
  getMood: () => Mood;
  setAutopilot: (
    x: number,
    y: number,
    seconds: number,
  ) => {
    id: string;
    receipt: AgentMotionReceipt;
    done: Promise<AgentMotionReceipt>;
  };
  releaseAutopilot: () => AgentMotionReceipt | null;
  getAutopilotReceipt: (id: string) => AgentMotionReceipt | null;
  setInputPaused: (on: boolean) => void;
  getPose: () => { yaw: number; pitch: number; warp: number };
  getAuthority: () => AuthorityPose;
  setPlanPaused: (on: boolean) => void;
  getScene: () => SceneView | null;
  setScene: (config: SceneConfig | null) => SceneView | null;
  saveWorldState: () => void;
  previewPlan: (spec: PreviewSpec) => PreviewTicket;
  confirmPlan: (id: string) => Promise<ExactMissionReceipt>;
  getHeading: () => number;
  getWarp: () => number;
  unlockAudio: () => void;
  dispose: () => void;
};

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<Settings>;
    const speed = typeof parsed.speed === "number" ? parsed.speed : DEFAULTS.speed;
    const density = typeof parsed.density === "number" ? parsed.density : DEFAULTS.density;
    return {
      speed: Math.min(1, Math.max(0, speed)),
      density: Math.min(1, Math.max(0, density)),
      muted: Boolean(parsed.muted),
    };
  } catch {
    return DEFAULTS;
  }
}

function persist(next: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* private mode */
  }
}

let requestSequence = 0;

function newRequestId(prefix: string): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `${prefix}-${uuid}`;
  requestSequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${requestSequence.toString(36)}`;
}

function scopedServerRequestId(context: AgentExecutionContext | undefined): string {
  if (!context) return newRequestId("legacy");
  let hash = 0x811c9dc5;
  for (let index = 0; index < context.origin.length; index += 1) {
    hash = Math.imul(hash ^ context.origin.charCodeAt(index), 0x01000193);
  }
  return `${(hash >>> 0).toString(16).padStart(8, "0")}-${context.requestId}`.slice(0, 80);
}

export function Warpfield() {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const readoutRef = useRef<HTMLSpanElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const recorderRef = useRef<FlightRecorder | null>(null);
  const chartOpenRef = useRef(false);
  const overlayRef = useRef(false);
  const busyRef = useRef(false);
  const executeCommandRef = useRef<
    (command: AgentCommand, context?: AgentExecutionContext) => Promise<AgentResult>
  >(async () => ({
    ok: false,
    protocol: PROTOCOL,
    error: "The ship is not ready.",
  }));
  const executeRef = useRef<(command: unknown) => Promise<AgentResult>>(async () => ({
    ok: false,
    protocol: PROTOCOL,
    error: "The ship is not ready.",
  }));
  const gatewayRef = useRef<AgentGateway | null>(null);
  if (!gatewayRef.current) {
    gatewayRef.current = new AgentGateway((command, context) =>
      executeCommandRef.current(command, context),
    );
  }

  const [speed, setSpeed] = useState(DEFAULTS.speed);
  const [density, setDensity] = useState(DEFAULTS.density);
  const [muted, setMuted] = useState(DEFAULTS.muted);
  const [latched, setLatched] = useState(false);
  const latchedRef = useRef(false);
  const settingsRef = useRef(DEFAULTS);
  const [hintOn, setHintOn] = useState(true);
  const [glError, setGlError] = useState<string | null>(null);
  const [composer, setComposer] = useState(false);
  const [wish, setWish] = useState("");
  const [busy, setBusy] = useState(false);
  const [sector, setSector] = useState("");
  const [line, setLine] = useState("");
  const [txOn, setTxOn] = useState(false);
  const [chartOpen, setChartOpen] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [worldView, setWorldView] = useState<SceneView | null>(null);
  const [planMode, setPlanMode] = useState<"language" | "goal" | "world">("language");
  const [planPrior, setPlanPrior] = useState([1, 1, 0, 1, 0, 2]);
  const closePlan = useCallback(() => {
    engineRef.current?.setPlanPaused(false);
    setPlanOpen(false);
  }, []);
  const [chartRev, setChartRev] = useState(0);
  const [ready, setReady] = useState(false);
  const [logError, setLogError] = useState("");

  useEffect(() => {
    engineRef.current?.setInputPaused(chartOpen || agentOpen || planOpen);
  }, [chartOpen, agentOpen, planOpen]);

  chartOpenRef.current = chartOpen;
  overlayRef.current = chartOpen || agentOpen || planOpen;
  latchedRef.current = latched;
  settingsRef.current = { speed, density, muted };
  busyRef.current = busy;

  useEffect(() => {
    const saved = loadSettings();
    setSpeed(saved.speed);
    setDensity(saved.density);
    setMuted(saved.muted);
    const recorder = FlightRecorder.load();
    recorderRef.current = recorder;
    setReady(false);

    const stage = stageRef.current;
    const canvas = canvasRef.current;
    const readout = readoutRef.current;
    if (!stage || !canvas || !readout) return;

    let dead = false;
    let raf = 0;
    let last = performance.now();
    let saveAt = 0;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const hintTimer = window.setTimeout(() => setHintOn(false), 6800);

    const track = (now: number) => {
      if (dead) return;
      raf = requestAnimationFrame(track);
      const engine = engineRef.current;
      const book = recorderRef.current;
      if (!engine || !book) return;
      let dt = (now - last) / 1000;
      last = now;
      if (dt > 0.05) dt = 0.05;
      if (dt <= 0) return;
      const grew = book.recordAuthority(dt, engine.getAuthority().position);
      if (grew && chartOpenRef.current) setChartRev((n) => n + 1);
      if (now - saveAt > 2500) {
        saveAt = now;
        if (book.dirty) book.save();
        engine.saveWorldState();
      }
    };

    void (async () => {
      const { WarpEngine } = await import("./engine");
      if (dead) return;
      try {
        const authority = await FlightAuthority.load(authorityUrl);
        if (dead) return;
        const world = loadWorld();
        if (world && !authority.restoreSnapshot(world)) saveWorld(null);
        setWorldView(authority.scene());
        const engine = new WarpEngine(canvas, {
          authority,
          stage,
          readout,
          cruise: saved.speed,
          density: starCount(saved.density),
          muted: saved.muted,
          reduced,
          onError: (message) => {
            engineRef.current = null;
            setReady(false);
            setGlError(message);
          },
        });
        engineRef.current = engine;
        stage.dataset.worldActive = String(Boolean(authority.scene()));
        engine.setInputPaused(overlayRef.current);
        engine.start();
        setReady(true);
        raf = requestAnimationFrame(track);
      } catch (err) {
        if (!dead) {
          setReady(false);
          setGlError(err instanceof Error ? err.message : "WebGL unavailable");
        }
      }
    })();

    return () => {
      dead = true;
      window.clearTimeout(hintTimer);
      cancelAnimationFrame(raf);
      window.speechSynthesis?.cancel();
      recorderRef.current?.save();
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!chartOpen && !agentOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setChartOpen(false);
        setAgentOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chartOpen, agentOpen]);

  useEffect(() => {
    engineRef.current?.setCruise(speed);
  }, [speed]);
  useEffect(() => {
    engineRef.current?.setDensity(starCount(density));
  }, [density]);
  useEffect(() => {
    engineRef.current?.setLatchedBoost(latched);
  }, [latched]);
  useEffect(() => {
    engineRef.current?.setMuted(muted);
  }, [muted]);

  function commit(next: Settings) {
    persist(next);
  }

  function readPose(): AgentPose | null {
    const engine = engineRef.current;
    if (!engine) return null;
    const pose = engine.getPose();
    return {
      heading: pose.yaw,
      pitch: pose.pitch,
      warp: pose.warp,
      cruise: settingsRef.current.speed,
      boost: latchedRef.current,
      muted: settingsRef.current.muted,
      mood: engine.getMood(),
      authority: engine.getAuthority(),
    };
  }

  function chartPayload(): NonNullable<AgentResult["chart"]> | undefined {
    const book = recorderRef.current;
    if (!book) return undefined;
    const brief = book.brief();
    return {
      course: brief.course,
      entry: book.entry,
      x: book.x,
      y: book.y,
      count: book.samples.length,
      places: brief.places,
      samples: book.samples.slice(-16),
    };
  }

  async function runClearance(
    nextWish: string,
    spoken: boolean,
    requestId = newRequestId("clearance"),
  ): Promise<AgentResult> {
    if (busyRef.current) {
      return { ok: false, protocol: PROTOCOL, error: "Give the channel a second." };
    }
    const engine = engineRef.current;
    const flight = recorderRef.current;
    if (!engine || !flight) {
      return { ok: false, protocol: PROTOCOL, error: "The ship is not ready." };
    }
    busyRef.current = true;
    setBusy(true);
    setHintOn(false);
    if (spoken) engine.unlockAudio();
    try {
      const result = await requestClearance({
        data: {
          wish: nextWish,
          warp: engine.getWarp(),
          heading: engine.getHeading(),
          requestId,
          spoken,
        },
      });
      if (!result.ok || !("sector" in result)) {
        const error = result.ok ? "Navigation answered in a form I could not fly." : result.error;
        setSector("No clearance");
        setLine(error);
        setTxOn(true);
        return { ok: false, protocol: PROTOCOL, error };
      }
      setSector(result.sector);
      setLine(result.line);
      setTxOn(true);
      engine.setMood(result.mood);
      flight.setMood(result.mood);
      const motion = engine.setAutopilot(result.steerX, result.steerY, 8);
      void motion.done.then((receipt) => {
        if (receipt.status !== "completed") return;
        flight.recordAuthority(0, engine.getAuthority().position);
        if (!receipt.authority?.endPosition) return;
        flight.dropPlace(result.sector, result.line, result.mood, receipt.authority.endPosition);
        setChartRev((n) => n + 1);
      });
      if (spoken && !settingsRef.current.muted) speakLocally(result.line);
      return {
        ok: true,
        protocol: PROTOCOL,
        pose: readPose() ?? undefined,
        motion: motion.receipt,
        clearance: { sector: result.sector, line: result.line, mood: result.mood },
        modelEvidence: result.evidence,
        chart: chartPayload(),
      };
    } catch {
      setSector("No clearance");
      setLine("The channel dropped.");
      setTxOn(true);
      return { ok: false, protocol: PROTOCOL, error: "The channel dropped." };
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function runLog(spoken: boolean, requestId = newRequestId("log")): Promise<AgentResult> {
    if (busyRef.current) {
      return { ok: false, protocol: PROTOCOL, error: "Give the channel a second." };
    }
    const flight = recorderRef.current;
    const engine = engineRef.current;
    if (!flight) {
      return { ok: false, protocol: PROTOCOL, error: "The ship is not ready." };
    }
    if (flight.samples.length < 2) {
      return {
        ok: false,
        protocol: PROTOCOL,
        error: "Fly first. The log is written from the trace.",
      };
    }
    busyRef.current = true;
    setBusy(true);
    setLogError("");
    if (spoken) engine?.unlockAudio();
    try {
      const result = await writeFlightLog({
        data: { ...flight.brief(), requestId, spoken },
      });
      if (!result.ok || !("entry" in result)) {
        const error = result.ok ? "Navigation answered in a form I could not keep." : result.error;
        setLogError(error);
        return { ok: false, protocol: PROTOCOL, error };
      }
      flight.setEntry(result.entry);
      setChartRev((n) => n + 1);
      if (spoken && !settingsRef.current.muted) speakLocally(result.entry);
      return {
        ok: true,
        protocol: PROTOCOL,
        entry: result.entry,
        modelEvidence: result.evidence,
        pose: readPose() ?? undefined,
        chart: chartPayload(),
      };
    } catch {
      setLogError("The channel dropped.");
      return { ok: false, protocol: PROTOCOL, error: "The channel dropped." };
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function ask(event: FormEvent) {
    event.preventDefault();
    void runClearance(wish, true, newRequestId("ui-clearance"));
  }

  function writeLog() {
    void runLog(true, newRequestId("ui-log"));
  }

  executeCommandRef.current = async (parsed, context) => {
    const engine = engineRef.current;
    const flight = recorderRef.current;
    if (!engine || !flight) {
      return { ok: false, protocol: PROTOCOL, error: "The ship is not ready." };
    }
    if (parsed.op === "pose") {
      return { ok: true, protocol: PROTOCOL, pose: readPose() ?? undefined };
    }
    if (parsed.op === "steer") {
      const handle = engine.setAutopilot(parsed.x, parsed.y, parsed.seconds);
      const motion = parsed.wait ? await handle.done : handle.receipt;
      return {
        ok: true,
        protocol: PROTOCOL,
        pose: readPose() ?? undefined,
        motion,
      };
    }
    if (parsed.op === "release") {
      const motion = engine.releaseAutopilot();
      return {
        ok: true,
        protocol: PROTOCOL,
        pose: readPose() ?? undefined,
        ...(motion ? { motion } : {}),
      };
    }
    if (parsed.op === "cruise") {
      setSpeed(parsed.value);
      settingsRef.current = { ...settingsRef.current, speed: parsed.value };
      commit({ ...settingsRef.current });
      const pose = readPose();
      return {
        ok: true,
        protocol: PROTOCOL,
        pose: pose ? { ...pose, cruise: parsed.value } : undefined,
      };
    }
    if (parsed.op === "boost") {
      latchedRef.current = parsed.on;
      setLatched(parsed.on);
      const pose = readPose();
      return {
        ok: true,
        protocol: PROTOCOL,
        pose: pose ? { ...pose, boost: parsed.on } : undefined,
      };
    }
    if (parsed.op === "mute") {
      settingsRef.current = { ...settingsRef.current, muted: parsed.on };
      setMuted(parsed.on);
      commit({ ...settingsRef.current });
      const pose = readPose();
      return {
        ok: true,
        protocol: PROTOCOL,
        pose: pose ? { ...pose, muted: parsed.on } : undefined,
      };
    }
    if (parsed.op === "chart") {
      return {
        ok: true,
        protocol: PROTOCOL,
        pose: readPose() ?? undefined,
        chart: chartPayload(),
      };
    }
    if (parsed.op === "clear-chart") {
      engine.releaseAutopilot();
      flight.clear();
      flight.recordAuthority(0, engine.getAuthority().position);
      engine.setMood("amber");
      setLogError("");
      setSector("");
      setLine("");
      setTxOn(false);
      setChartRev((n) => n + 1);
      return {
        ok: true,
        protocol: PROTOCOL,
        pose: readPose() ?? undefined,
        chart: chartPayload(),
      };
    }
    const requestId = scopedServerRequestId(context);
    if (parsed.op === "clearance") {
      return runClearance(parsed.wish, parsed.speak, requestId);
    }
    return runLog(parsed.speak, requestId);
  };

  executeRef.current = async (raw) => {
    const parsed = parseCommand(raw, { defaultSpeak: true });
    if ("error" in parsed) {
      return { ok: false, protocol: PROTOCOL, error: parsed.error };
    }
    return executeCommandRef.current(parsed);
  };

  useEffect(() => {
    const gateway = gatewayRef.current;
    if (!gateway) return;
    const api = {
      protocol: PROTOCOL,
      protocols: AGENT_DESCRIPTOR.protocols,
      ready: () => Boolean(engineRef.current),
      execute: (command: unknown) => executeRef.current(command),
      executeV2: (envelope: unknown) => gateway.run(envelope, window.location.origin),
      describe: () => AGENT_DESCRIPTOR,
    } as const;
    window.warpfield = api;

    const onMessage = (event: MessageEvent) => {
      const data = event.data as {
        type?: string;
        id?: unknown;
        command?: unknown;
        envelope?: unknown;
      } | null;
      if (!data) return;
      if (event.origin !== window.location.origin && !isGrokEmbedderOrigin(event.origin)) return;
      const source = event.source;
      if (!source || !("postMessage" in source)) return;

      if (data.type === "warpfield.agent") {
        void executeRef.current(data.command).then((result) => {
          (source as Window).postMessage(
            { type: "warpfield.agent.result", id: data.id ?? null, result },
            event.origin,
          );
        });
        return;
      }
      if (data.type !== "warpfield.agent.v2") return;
      const envelope =
        data.envelope ??
        ({
          protocol: PROTOCOL_V2,
          requestId: typeof data.id === "string" ? data.id : "",
          command: data.command,
        } as const);
      void gateway.run(envelope, event.origin).then((receipt) => {
        (source as Window).postMessage(
          { type: "warpfield.agent.v2.result", receipt },
          event.origin,
        );
      });
    };
    window.addEventListener("message", onMessage);
    return () => {
      if (window.warpfield === api) delete window.warpfield;
      window.removeEventListener("message", onMessage);
    };
  }, []);
  const book = recorderRef.current;

  return (
    <div className="stage" ref={stageRef}>
      <canvas ref={canvasRef} aria-hidden="true" />
      <p className="world-hazard-warning" role="status">
        Obstacle ahead · movement held by world authority
      </p>
      <div className="reticle" aria-hidden="true">
        <span />
        <span />
      </div>
      <header className="topbar">
        <div className="mast">
          <h1 className="brand">Warpfield</h1>
          <div className="top-actions" data-ui>
            <button
              type="button"
              className="text-btn"
              aria-expanded={composer}
              onClick={() => {
                setComposer((on) => !on);
                setHintOn(false);
              }}
            >
              Navigate
            </button>
            <button
              type="button"
              className="text-btn"
              aria-expanded={chartOpen}
              onClick={() => {
                setAgentOpen(false);
                setChartOpen((on) => !on);
                setHintOn(false);
                setChartRev((n) => n + 1);
              }}
            >
              Chart
            </button>
            <button
              type="button"
              className="text-btn"
              disabled={!ready}
              aria-expanded={planOpen}
              onClick={() => {
                const engine = engineRef.current;
                if (!engine) return;
                setChartOpen(false);
                setAgentOpen(false);
                setComposer(false);
                setHintOn(false);
                setPlanPrior([
                  1,
                  1,
                  ["amber", "ice", "violet"].indexOf(engine.getMood()),
                  speed < 0.34 ? 0 : speed > 0.67 ? 2 : 1,
                  Number(latched),
                  2,
                ]);
                engine.setPlanPaused(true);
                setWorldView(engine.getScene());
                setPlanMode("language");
                setPlanOpen(true);
              }}
            >
              Plan
            </button>
            <button
              type="button"
              className="text-btn"
              disabled={!ready}
              onClick={() => {
                const engine = engineRef.current;
                if (!engine) return;
                setChartOpen(false);
                setAgentOpen(false);
                setComposer(false);
                setHintOn(false);
                engine.setPlanPaused(true);
                setWorldView(engine.getScene());
                setPlanMode("world");
                setPlanOpen(true);
              }}
            >
              World
            </button>
            <button
              type="button"
              className="text-btn"
              aria-expanded={agentOpen}
              onClick={() => {
                setChartOpen(false);
                setAgentOpen((on) => !on);
                setHintOn(false);
              }}
            >
              Agent
            </button>
          </div>
        </div>
        <p className="readout">
          <span ref={readoutRef}>0.55</span>
          <span className="unit">c</span>
        </p>
      </header>
      {composer ? (
        <form className="composer" data-ui onSubmit={ask}>
          <input
            className="wish"
            value={wish}
            maxLength={140}
            placeholder="Somewhere quiet"
            aria-label="Where should navigation send you"
            onChange={(event) => setWish(event.target.value)}
          />
          <button type="submit" className="send-btn" disabled={busy}>
            {busy ? "Listening" : "Send"}
          </button>
        </form>
      ) : null}
      <p
        className={txOn && !chartOpen && !agentOpen ? "transmission" : "transmission is-gone"}
        role="status"
      >
        <span className="sector">{sector}</span>
        <span className="tx-line">{line}</span>
      </p>
      <p className={hintOn && !txOn && !chartOpen && !agentOpen ? "hint" : "hint is-gone"}>
        <span className="hint-main">Steer with your pointer</span>
        <span className="hint-sub">Hold to boost · Ask for a sector</span>
      </p>
      {glError ? (
        <p className="gl-error" role="alert">
          This view needs WebGL. {glError}
        </p>
      ) : null}
      <div className="dock-wrap">
        <div className="dock" data-ui>
          <Slider
            label="Speed"
            value={speed}
            valueText={`${Math.round(speed * 100)} percent cruise`}
            onChange={(value) => {
              setSpeed(value);
              commit({ speed: value, density, muted });
              setHintOn(false);
            }}
          />
          <Slider
            label="Density"
            value={density}
            valueText={`${starCount(density)} stars`}
            onChange={(value) => {
              setDensity(value);
              commit({ speed, density: value, muted });
              setHintOn(false);
            }}
          />
          <div className="actions">
            <button
              type="button"
              className="boost-btn"
              aria-pressed={latched}
              onClick={() => {
                setLatched((on) => !on);
                setHintOn(false);
              }}
            >
              <Zap aria-hidden="true" />
              Boost
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-pressed={muted}
              aria-label={muted ? "Unmute hum" : "Mute hum"}
              onClick={() => {
                const next = !muted;
                setMuted(next);
                commit({ speed, density, muted: next });
              }}
            >
              {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
            </button>
          </div>
        </div>
      </div>
      {chartOpen && ready && book ? (
        <ChartSheet
          tick={chartRev}
          samples={book.samples}
          places={book.places}
          entry={book.entry}
          busy={busy}
          error={logError}
          onClose={() => setChartOpen(false)}
          onWrite={() => void writeLog()}
          onClear={() => {
            engineRef.current?.releaseAutopilot();
            book.clear();
            const currentAuthority = engineRef.current?.getAuthority();
            if (currentAuthority) book.recordAuthority(0, currentAuthority.position);
            engineRef.current?.setMood("amber");
            setLogError("");
            setSector("");
            setLine("");
            setTxOn(false);
            setChartRev((n) => n + 1);
          }}
        />
      ) : null}
      {planOpen ? (
        <PlanSheet
          initialMode={planMode}
          world={worldView}
          onWorldChange={(config) => {
            const engine = engineRef.current;
            if (!engine) throw Error("Ship not ready");
            const v = engine.setScene(config);
            setWorldView(v);
            return v;
          }}
          prior={planPrior}
          pose={() => {
            const engine = engineRef.current;
            if (!engine) throw Error("Ship not ready");
            return engine.getAuthority();
          }}
          onPreview={(spec) => {
            const engine = engineRef.current;
            if (!engine) throw Error("Ship not ready");
            return engine.previewPlan(spec);
          }}
          onClose={closePlan}
          onConfirm={(ticket, skillName) => {
            const engine = engineRef.current;
            if (!engine) throw Error("Ship not ready");
            const done = engine.confirmPlan(ticket.id);
            setPlanOpen(false);
            setSector("Confirmed flight");
            setLine("Executing the approved exact plan.");
            setTxOn(true);
            void done.then((receipt) => {
              if (receipt.status === "completed" && ticket.spec.kind === "program") {
                const flight = recorderRef.current;
                if (flight) {
                  flight.recordAuthority(0, engine.getAuthority().position);
                  // The final visited destination is grounded by the verified program.
                  const last = ticket.program?.visits.at(-1);
                  if (last !== undefined)
                    flight.dropPlace(
                      DESTINATIONS[last].name,
                      "Verified mission",
                      engine.getMood(),
                      engine.getAuthority().position,
                    );
                  flight.save();
                }
                if (skillName?.trim()) retainSkill(skillName, ticket, receipt);
                engine.saveWorldState();
              }
              setSector(
                receipt.status === "completed" ? "Flight verified" : "Flight " + receipt.status,
              );
              setLine(
                receipt.status === "completed"
                  ? "Exact end digest " + receipt.actualDigest
                  : (receipt.reason ?? "The approved flight did not match its preview."),
              );
              setTxOn(true);
              setChartRev((n) => n + 1);
            });
          }}
        />
      ) : null}
      {agentOpen ? (
        <AgentSheet
          onClose={() => setAgentOpen(false)}
          onRun={(command) =>
            gatewayRef.current!.run(
              {
                protocol: PROTOCOL_V2,
                requestId: newRequestId("sheet"),
                command,
              },
              window.location.origin,
            )
          }
        />
      ) : null}
    </div>
  );
}

function Slider({
  label,
  value,
  valueText,
  onChange,
}: {
  label: string;
  value: number;
  valueText: string;
  onChange: (value: number) => void;
}) {
  const pct = Math.round(value * 1000);
  return (
    <label className="ctrl">
      <span className="ctrl-label">{label}</span>
      <input
        className="warp-slider"
        type="range"
        min={0}
        max={1000}
        step={1}
        value={pct}
        aria-valuemin={0}
        aria-valuemax={1000}
        aria-valuenow={pct}
        aria-valuetext={valueText}
        suppressHydrationWarning
        onChange={(e) => onChange(Number(e.target.value) / 1000)}
        style={{ "--p": `${value * 100}%`, caretColor: "transparent" } as CSSProperties}
      />
    </label>
  );
}
