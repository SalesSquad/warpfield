import { useEffect, useRef, useState, type FormEvent } from "react";
import { SubwordPlanner } from "@/lib/neural/subword";
import modelUrl from "@/lib/neural/v6-random.bin?url";
import {
  decodeLegs,
  type PreviewSpec,
  type PreviewTicket,
  type Triple,
} from "@/lib/authority/preview-types";
import type { AuthorityPose } from "@/lib/authority/runtime";
type Props = {
  pose: () => AuthorityPose;
  prior: number[];
  onPreview: (spec: PreviewSpec) => PreviewTicket;
  onConfirm: (id: string) => void;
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
export function PlanSheet({ pose, prior, onPreview, onConfirm, onClose }: Props) {
  const [mode, setMode] = useState<"language" | "goal">("language");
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
            <p>V6 · local counterfactual navigation</p>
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
                  onConfirm(preview.id);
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
