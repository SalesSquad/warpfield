import { useEffect, useRef, useState, type FormEvent } from "react";
import { SubwordPlanner } from "@/lib/neural/subword";
import modelUrl from "@/lib/neural/v6-random.bin?url";
import { OperationModel } from "@/lib/world/semantic";
import opsUrl from "@/lib/world/operations.bin?url";
import {
  decodeLegs,
  type PreviewSpec,
  type PreviewTicket,
  type Triple,
} from "@/lib/authority/preview-types";
import type { AuthorityPose } from "@/lib/authority/runtime";
import {
  DEFAULT_PROGRAM,
  DESTINATIONS,
  parseProgram,
  formatProgram,
  loadSkills,
  type SceneConfig,
  type SceneView,
} from "@/lib/world/program";
type Props = {
  pose: () => AuthorityPose;
  prior: number[];
  initialMode: "language" | "goal" | "world";
  world: SceneView | null;
  onWorldChange: (config: SceneConfig | null) => SceneView | null;
  onPreview: (spec: PreviewSpec) => PreviewTicket;
  onConfirm: (ticket: PreviewTicket, skillName?: string) => void;
  onClose: () => void;
};
let modelPromise: Promise<SubwordPlanner> | null = null;
function model() {
  if (!modelPromise)
    modelPromise = fetch(modelUrl)
      .then(async (r) => {
        if (!r.ok) throw Error("Local model unavailable");
        return new SubwordPlanner(await r.arrayBuffer());
      })
      .catch((e) => {
        modelPromise = null;
        throw e;
      });
  return modelPromise;
}
let opsPromise: Promise<OperationModel> | null = null;
function operations() {
  if (!opsPromise)
    opsPromise = fetch(opsUrl)
      .then(async (r) => {
        if (!r.ok) throw Error("Local operation model unavailable");
        return new OperationModel(await r.arrayBuffer());
      })
      .catch((e) => {
        opsPromise = null;
        throw e;
      });
  return opsPromise;
}
function PathPreview({ ticket }: { ticket: PreviewTicket }) {
  const first = ticket.points[0],
    local = ticket.points.map((p) => p.map((v, i) => v - first[i]));
  const project = (x: number, y: number, z: number) => [x - z * 0.35, -y + z * 0.55];
  const projected = local.map((p) => project(p[0], p[1], p[2]));
  const x = projected.map((p) => p[0]),
    y = projected.map((p) => p[1]);
  const minX = Math.min(...x),
    maxX = Math.max(...x),
    minY = Math.min(...y),
    maxY = Math.max(...y);
  const scale = Math.min(280 / Math.max(1, maxX - minX), 122 / Math.max(1, maxY - minY));
  const xy = projected.map((p) => [
    160 + (p[0] - (minX + maxX) / 2) * scale,
    80 + (p[1] - (minY + maxY) / 2) * scale,
  ]);
  return (
    <svg
      className="flight-preview-path"
      viewBox="0 0 320 160"
      role="img"
      aria-label="Projected exact three-dimensional flight path"
    >
      <path d="M20 80H300M160 12V148" stroke="currentColor" opacity=".14" fill="none" />
      <polyline
        points={xy.map((p) => p.join(",")).join(" ")}
        fill="none"
        stroke="#8bd6ff"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <circle cx={xy[0][0]} cy={xy[0][1]} r="4" fill="white" />
      <circle cx={xy.at(-1)![0]} cy={xy.at(-1)![1]} r="5" fill="#8bd6ff" />
      <text x="12" y="151" fill="currentColor" fontSize="10" opacity=".7">
        Projected world coordinates · exact branch
      </text>
    </svg>
  );
}
function WorldAtlas({
  world,
  ship,
  ticket,
}: {
  world: SceneView;
  ship: Triple;
  ticket: PreviewTicket | null;
}) {
  const origin = world.config.origin,
    scale = 0.00022;
  const xy = (p: Triple) => [160 + (p[0] - origin[0]) * scale, 113 + (p[2] - origin[2]) * scale];
  const [sx, sy] = xy(ship);
  return (
    <svg
      className="world-atlas"
      viewBox="0 0 320 226"
      role="img"
      aria-label="Persistent three-dimensional world projected onto X Z plane"
    >
      <defs>
        <pattern id="world-grid" width="32" height="32" patternUnits="userSpaceOnUse">
          <path d="M32 0H0V32" fill="none" stroke="#7193ac" strokeOpacity=".17" />
        </pattern>
      </defs>
      <rect width="320" height="226" rx="8" fill="#09121f" />
      <rect width="320" height="226" fill="url(#world-grid)" />
      {world.objects.map((o) => {
        const [x, y] = xy(o.position);
        const hazard = o.kind.includes("asteroid");
        return (
          <g key={o.id}>
            <circle
              cx={x}
              cy={y}
              r={Math.max(3, o.radius * scale)}
              fill={hazard ? "#ef8b771b" : "#83dbff22"}
              stroke={hazard ? "#df8a7c" : "#9de2ff"}
              strokeDasharray={o.kind === "moving-asteroid" ? "3 2" : undefined}
            />
            {!hazard ? (
              <text x={x + 8} y={y - 5} fill="#d0e4ef" fontSize="9">
                {o.name}
              </text>
            ) : null}
          </g>
        );
      })}
      {ticket && ticket.spec.kind === "program" ? (
        <polyline
          points={ticket.points.map((p) => xy(p).join(",")).join(" ")}
          fill="none"
          stroke="#96f4d0"
          strokeWidth="1.7"
        />
      ) : null}
      <circle cx={sx} cy={sy} r="4" fill="white" />
      <text x="10" y="214" fontSize="9" fill="#a9bdce">
        World {world.config.seed} · X/Z projection · tick {world.tick}
      </text>
    </svg>
  );
}
export function PlanSheet({
  pose,
  prior,
  initialMode,
  world,
  onWorldChange,
  onPreview,
  onConfirm,
  onClose,
}: Props) {
  const [mode, setMode] = useState<"language" | "goal" | "world">(initialMode);
  const [program, setProgram] = useState(DEFAULT_PROGRAM);
  const [worldInput, setWorldInput] = useState<"typed" | "neural">("typed");
  const [instructions, setInstructions] = useState(
    "keep 2 clearance\nchoose quickest route\nfly to aurora\nwait 1 seconds\nreturn home",
  );
  const [seed, setSeed] = useState(String(world?.config.seed ?? 0));
  const [skillName, setSkillName] = useState("Aurora survey");
  const [skills] = useState(() => loadSkills());
  const [lang, setLang] = useState("en");
  const [wish, setWish] = useState("turn left, climb, ice blue, for 2 seconds");
  const [legs, setLegs] = useState("one");
  const [offset, setOffset] = useState(["0", "0", "-100"]);
  const [preview, setPreview] = useState<PreviewTicket | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confidence, setConfidence] = useState<number | null>(null);
  const generation = useRef(0);
  function invalidate() {
    generation.current++;
    setPreview(null);
    setConfidence(null);
    setError("");
    setBusy(false);
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        generation.current++;
        onClose();
      }
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      generation.current++;
    };
  }, [onClose]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const g = ++generation.current;
    setBusy(true);
    setPreview(null);
    setError("");
    setConfidence(null);
    try {
      let spec: PreviewSpec;
      if (mode === "language") {
        if (!wish.trim() || Array.from(wish).length > 512)
          throw Error("Enter a flight instruction");
        const planner = await model();
        if (g !== generation.current) return;
        const kind = legs === "two" ? "mission" : "nav";
        const pred = planner.predict(
          (kind === "mission" ? "MISSION" : "NAV") +
            " " +
            lang +
            " state=" +
            prior.join(",") +
            " " +
            wish.trim(),
        );
        if (pred.confidence?.length) setConfidence(Math.min(...pred.confidence));
        spec = { kind: "controls", legs: decodeLegs(pred.actions, kind) };
      } else if (mode === "world") {
        if (!world) throw Error("Create a world first");
        let ops;
        if (worldInput === "neural") {
          const m = await operations();
          if (g !== generation.current) return;
          const proposed = m.propose(instructions);
          ops = proposed.ops;
          setConfidence(Math.min(...proposed.confidences));
          setProgram(formatProgram(ops));
        } else ops = parseProgram(program);
        spec = { kind: "program", scene: world.config, ops };
      } else {
        const numbers = offset.map((s) => (s.trim() === "" ? NaN : Number(s)));
        if (!numbers.every((v) => Number.isFinite(v) && Math.abs(v) <= 1000))
          throw Error("Offsets must be between −1000 and 1000");
        const p = pose().position;
        spec = {
          kind: "goal",
          target: p.map((v, i) => v + Math.round(numbers[i] * 1024)) as Triple,
        };
      }
      if (g === generation.current) setPreview(onPreview(spec));
    } catch (err) {
      if (g === generation.current)
        setError(err instanceof Error ? err.message : "Plan unavailable");
    } finally {
      if (g === generation.current) setBusy(false);
    }
  }
  return (
    <div
      className="chart-layer"
      data-ui
      onClick={() => {
        generation.current++;
        onClose();
      }}
    >
      <section
        className="chart-panel flight-plan-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Flight plan preview"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="chart-head">
          <div>
            <h2>Flight plan</h2>
            <p>V7 · exact mission compiler</p>
          </div>
          <button
            type="button"
            className="text-btn"
            onClick={() => {
              generation.current++;
              onClose();
            }}
          >
            Close
          </button>
        </header>
        <p className="chart-empty">
          Flight is paused. Review the exact predicted path before authorizing any movement.
          Language interpretation is experimental; it may misunderstand your instruction.
        </p>
        <form className="agent-form" onSubmit={submit}>
          <label className="ctrl">
            <span className="ctrl-label">Navigation mode</span>
            <select
              value={mode}
              onChange={(e) => {
                invalidate();
                setMode(e.target.value as typeof mode);
              }}
            >
              <option value="language">Local neural plan</option>
              <option value="goal">Exact 3D goal search</option>
              <option value="world">World mission</option>
            </select>
          </label>
          {mode === "language" ? (
            <>
              <div className="flight-plan-grid">
                <label className="ctrl">
                  <span className="ctrl-label">Language</span>
                  <select
                    value={lang}
                    onChange={(e) => {
                      invalidate();
                      setLang(e.target.value);
                    }}
                  >
                    <option value="en">English</option>
                    <option value="fi">Suomi</option>
                    <option value="sv">Svenska</option>
                  </select>
                </label>
                <label className="ctrl">
                  <span className="ctrl-label">Legs</span>
                  <select
                    value={legs}
                    onChange={(e) => {
                      invalidate();
                      setLegs(e.target.value);
                    }}
                  >
                    <option value="one">One</option>
                    <option value="two">Two, separated by ;</option>
                  </select>
                </label>
              </div>
              <label className="ctrl">
                <span className="ctrl-label">Instruction</span>
                <textarea
                  className="agent-command"
                  rows={3}
                  maxLength={512}
                  value={wish}
                  onChange={(e) => {
                    invalidate();
                    setWish(e.target.value);
                  }}
                  aria-label="Flight plan instruction"
                />
              </label>
            </>
          ) : mode === "world" ? (
            <>
              <div className="world-scene-header">
                <label className="ctrl">
                  <span className="ctrl-label">World seed</span>
                  <input
                    type="number"
                    min="0"
                    max="4294967295"
                    value={seed}
                    onChange={(e) => {
                      invalidate();
                      setSeed(e.target.value);
                    }}
                  />
                </label>
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    invalidate();
                    try {
                      const n = Number(seed);
                      if (!/^\d+$/.test(seed) || !Number.isInteger(n) || n < 0 || n > 0xffffffff)
                        throw Error("Invalid world seed");
                      onWorldChange({
                        schema: "warpfield.scene.v1",
                        seed: n,
                        origin: pose().position,
                      });
                    } catch (e) {
                      setError(e instanceof Error ? e.message : "World unavailable");
                    }
                  }}
                >
                  {world ? "New world" : "Create world"}
                </button>
                {world ? (
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => {
                      invalidate();
                      try {
                        onWorldChange(null);
                      } catch (e) {
                        setError(String(e));
                      }
                    }}
                  >
                    Leave world
                  </button>
                ) : null}
              </div>
              {world ? <WorldAtlas world={world} ship={pose().position} ticket={preview} /> : null}
              <div className="world-template-row">
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    invalidate();
                    setWorldInput("typed");
                    setProgram(DEFAULT_PROGRAM);
                    setSkillName("Aurora survey");
                  }}
                >
                  Station survey
                </button>
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    invalidate();
                    setWorldInput("typed");
                    setProgram("AVOID 2\nOPTIMIZE time\nTRANSIT frost\nRETURN");
                    setSkillName("Gate circuit");
                  }}
                >
                  Gate circuit
                </button>
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    invalidate();
                    setWorldInput("typed");
                    setProgram("AVOID 2\nMAINTAIN 40 2\nRETURN");
                    setSkillName("Altitude hold");
                  }}
                >
                  Altitude hold
                </button>
              </div>
              {skills.length ? (
                <label className="ctrl">
                  <span className="ctrl-label">Verified reusable skills</span>
                  <select
                    defaultValue=""
                    onChange={(e) => {
                      const s = skills.find((s) => s.name === e.target.value);
                      if (s) {
                        invalidate();
                        setWorldInput("typed");
                        setProgram(formatProgram(s.ops));
                        setSkillName(s.name);
                      }
                    }}
                  >
                    <option value="">Choose a saved skill</option>
                    {skills.map((s) => (
                      <option key={s.name} value={s.name}>
                        {s.name} · {s.uses} verified
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <label className="ctrl">
                <span className="ctrl-label">Mission input</span>
                <select
                  value={worldInput}
                  onChange={(e) => {
                    invalidate();
                    setWorldInput(e.target.value as typeof worldInput);
                  }}
                >
                  <option value="typed">Exact typed program</option>
                  <option value="neural">Local neural instructions (EN/FI/SV/DE)</option>
                </select>
              </label>
              {worldInput === "neural" ? (
                <label className="ctrl">
                  <span className="ctrl-label">One instruction per line</span>
                  <textarea
                    rows={5}
                    className="agent-command"
                    maxLength={2048}
                    value={instructions}
                    aria-label="Natural language mission"
                    onChange={(e) => {
                      invalidate();
                      setInstructions(e.target.value);
                    }}
                  />
                </label>
              ) : (
                <label className="ctrl">
                  <span className="ctrl-label">Mission program</span>
                  <textarea
                    rows={5}
                    className="agent-command"
                    maxLength={2048}
                    value={program}
                    onChange={(e) => {
                      invalidate();
                      setProgram(e.target.value);
                    }}
                    aria-label="Mission program"
                  />
                </label>
              )}
              <p className="chart-empty">
                NAVIGATE home/aurora/ember/frost/silver; AVOID units; MAINTAIN altitude seconds;
                OPTIMIZE time/effort; WAIT seconds; RETURN; TRANSIT frost/silver. Gates are linked
                physical routes, not teleportation. Effort is a simulation cost proxy.
              </p>
              <label className="ctrl">
                <span className="ctrl-label">Save verified skill as (optional)</span>
                <input
                  className="agent-command"
                  value={skillName}
                  maxLength={60}
                  onChange={(e) => setSkillName(e.target.value)}
                />
              </label>
            </>
          ) : (
            <div className="flight-plan-grid flight-plan-three">
              {offset.map((v, i) => (
                <label className="ctrl" key={i}>
                  <span className="ctrl-label">{["X", "Y", "Z"][i]} offset</span>
                  <input
                    type="number"
                    min="-1000"
                    max="1000"
                    value={v}
                    onChange={(e) => {
                      invalidate();
                      setOffset((a) => a.map((x, j) => (i === j ? e.target.value : x)));
                    }}
                  />
                </label>
              ))}
            </div>
          )}
          <button className="log-btn" type="submit" disabled={busy}>
            {busy ? "Computing" : "Preview route"}
          </button>
        </form>
        {error ? (
          <p role="alert" className="flight-plan-error">
            {error}
          </p>
        ) : null}
        {preview ? (
          <div data-testid="flight-plan-preview" className="flight-plan-result">
            <PathPreview ticket={preview} />
            <p>
              {preview.ticks} ticks · {(preview.ticks / 60).toFixed(2)} s · calculation{" "}
              {preview.milliseconds.toFixed(2)} ms
            </p>
            {preview.program ? (
              <div>
                <p>
                  {preview.program.detours} detour waypoints · {preview.program.runs} reusable
                  control runs · {preview.program.compiledTicks} compiled ticks ·{" "}
                  {preview.program.work} search ticks
                </p>
                <p>
                  Verified visits:{" "}
                  {preview.program.visits.map((id) => DESTINATIONS[id].name).join(" → ") ||
                    "Stationary hold"}{" "}
                  · clearance {preview.program.clearance / 1024} units
                </p>
                <pre className="world-program-proof">
                  {preview.spec.kind === "program" ? formatProgram(preview.spec.ops) : ""}
                </pre>
              </div>
            ) : null}
            {preview.goal ? (
              <p>
                Controller {preview.goal.index} · {preview.goal.work} speculative ticks · lower
                bound {preview.goal.lowerBound}
              </p>
            ) : null}
            {preview.spec.kind === "controls" ? (
              <div>
                {preview.spec.legs.map((l, i) => (
                  <p key={i}>
                    Leg {i + 1}: {l.yaw < 0 ? "left" : l.yaw > 0 ? "right" : "straight"},{" "}
                    {l.pitch < 0 ? "down" : l.pitch > 0 ? "up" : "level"}, {l.mood},{" "}
                    {l.speed === 1024 ? "slow" : l.speed === 4096 ? "normal" : "fast"}, boost{" "}
                    {l.boost ? "on" : "off"}, {l.ticks / 60}s
                  </p>
                ))}
              </div>
            ) : null}
            {confidence !== null ? (
              <p>
                Lowest model confidence {Math.round(confidence * 100)}% · not a calibrated safety
                probability.
              </p>
            ) : null}
            <p className="flight-plan-digest">
              Start {preview.start.digest} → end {preview.endDigest}
            </p>
            <button
              type="button"
              className="log-btn"
              onClick={() => {
                try {
                  onConfirm(preview, mode === "world" ? skillName : undefined);
                } catch (err) {
                  setError(err instanceof Error ? err.message : "Confirmation failed");
                  setPreview(null);
                }
              }}
            >
              Confirm flight
            </button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
