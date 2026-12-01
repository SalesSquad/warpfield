import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { Volume2, VolumeX, Zap } from "lucide-react";
import { requestClearance } from "@/lib/clearance";
import { starCount } from "./motion";

const KEY = "warpfield-settings-v1";

type Settings = { speed: number; density: number; muted: boolean };
const DEFAULTS: Settings = { speed: 0.62, density: 0.5, muted: false };

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return {
      speed: Math.min(1, Math.max(0, Number(parsed.speed ?? DEFAULTS.speed))),
      density: Math.min(1, Math.max(0, Number(parsed.density ?? DEFAULTS.density))),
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

type Engine = {
  setCruise: (v: number) => void;
  setDensity: (n: number) => void;
  setLatchedBoost: (on: boolean) => void;
  setMuted: (on: boolean) => void;
  setAutopilot: (x: number, y: number, seconds: number) => void;
  setMood: (mood: "amber" | "ice" | "violet") => void;
  getWarp: () => number;
  getHeading: () => number;
  unlockAudio: () => void;
  dispose: () => void;
};

export function Warpfield() {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const readoutRef = useRef<HTMLSpanElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const [speed, setSpeed] = useState(DEFAULTS.speed);
  const [density, setDensity] = useState(DEFAULTS.density);
  const [muted, setMuted] = useState(DEFAULTS.muted);
  const [latched, setLatched] = useState(false);
  const [hintOn, setHintOn] = useState(true);
  const [composer, setComposer] = useState(false);
  const [wish, setWish] = useState("");
  const [busy, setBusy] = useState(false);
  const [sector, setSector] = useState("");
  const [line, setLine] = useState("");
  const [txOn, setTxOn] = useState(false);

  useEffect(() => {
    const saved = loadSettings();
    setSpeed(saved.speed);
    setDensity(saved.density);
    setMuted(saved.muted);
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    const readout = readoutRef.current;
    if (!stage || !canvas || !readout) return;
    let dead = false;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const hintTimer = window.setTimeout(() => setHintOn(false), 6800);
    void (async () => {
      const { WarpEngine } = await import("./engine");
      if (dead) return;
      const engine = new WarpEngine(canvas, {
        stage,
        readout,
        cruise: saved.speed,
        density: starCount(saved.density),
        muted: saved.muted,
        reduced,
      });
      engineRef.current = engine;
      engine.start();
    })();
    return () => {
      dead = true;
      window.clearTimeout(hintTimer);
      audioRef.current?.pause();
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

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

  async function ask(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const engine = engineRef.current;
    if (!engine) return;
    setBusy(true);
    setHintOn(false);
    engine.unlockAudio();
    try {
      const result = await requestClearance({
        data: { wish, warp: engine.getWarp(), heading: engine.getHeading() },
      });
      if (!result.ok) {
        setSector("No clearance");
        setLine(result.error);
        setTxOn(true);
        return;
      }
      setSector(result.sector);
      setLine(result.line);
      setTxOn(true);
      engine.setMood(result.mood);
      engine.setAutopilot(result.steerX, result.steerY, 8);
      if (result.audioBase64 && !muted) {
        const bytes = Uint8Array.from(atob(result.audioBase64), (c) => c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
        audioRef.current?.pause();
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.onended = () => URL.revokeObjectURL(url);
        void audio.play().catch(() => URL.revokeObjectURL(url));
      }
    } catch {
      setSector("No clearance");
      setLine("The channel dropped.");
      setTxOn(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stage" ref={stageRef}>
      <canvas ref={canvasRef} aria-hidden="true" />
      <div className="reticle" aria-hidden="true">
        <span />
        <span />
      </div>
      <header className="topbar">
        <h1 className="brand">Warpfield</h1>
        <p className="readout">
          <span ref={readoutRef}>0.55</span>
          <span className="unit">c</span>
        </p>
      </header>
      <p className={txOn ? "transmission" : "transmission is-gone"} role="status">
        <span className="sector">{sector}</span>
        <span className="tx-line">{line}</span>
      </p>
      <p className={hintOn && !txOn ? "hint" : "hint is-gone"}>
        <span className="hint-main">Steer with your pointer</span>
        <span className="hint-sub">Hold to boost · Ask Grok for a course</span>
      </p>
      <div className="dock-wrap">
        <div className="dock" data-ui>
          {composer ? (
            <form className="composer" onSubmit={ask}>
              <input
                className="wish"
                value={wish}
                maxLength={140}
                placeholder="Somewhere quiet"
                aria-label="Where should Grok send you"
                onChange={(e) => setWish(e.target.value)}
              />
              <button type="submit" className="send-btn" disabled={busy}>
                {busy ? "Listening" : "Send"}
              </button>
            </form>
          ) : null}
          <Slider
            label="Speed"
            value={speed}
            valueText={`${Math.round(speed * 100)} percent cruise`}
            onChange={(value) => {
              setSpeed(value);
              persist({ speed: value, density, muted });
              setHintOn(false);
            }}
          />
          <Slider
            label="Density"
            value={density}
            valueText={`${starCount(density)} stars`}
            onChange={(value) => {
              setDensity(value);
              persist({ speed, density: value, muted });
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
              className="grok-btn"
              aria-expanded={composer}
              onClick={() => {
                setComposer((on) => !on);
                setHintOn(false);
              }}
            >
              Grok
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-pressed={muted}
              aria-label={muted ? "Unmute hum" : "Mute hum"}
              onClick={() => {
                const next = !muted;
                setMuted(next);
                persist({ speed, density, muted: next });
              }}
            >
              {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
            </button>
          </div>
        </div>
      </div>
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
