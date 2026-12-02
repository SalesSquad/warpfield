import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  AtlasFlight,
  STORE_KEY,
  type MissionPreview,
  type MissionReceipt,
  type Visit,
} from "@/lib/atlas/authority";
import { loadAtlasAssets, type AtlasAssets, toMeters } from "@/lib/atlas/assets";
import { atlasPin } from "@/lib/atlas/pin";
import type { AtlasView, ResidentSnapshot } from "@/lib/atlas/view";
import "./atlas.css";
type Session = { assets: AtlasAssets; flight: AtlasFlight; view: AtlasView };
type Mode = "loading" | "ready" | "flying" | "verified" | "interrupted" | "fault";
const label = (s: string) => s.replace(/[-_]/g, " ").replace(/^\w/, (x) => x.toUpperCase());
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
function download(name: string, data: string) {
  const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function AtlasExplorer() {
  const canvas = useRef<HTMLCanvasElement>(null),
    session = useRef<Session | null>(null);
  const [mode, setMode] = useState<Mode>("loading"),
    [status, setStatus] = useState("Verifying original world");
  const [assets, setAssets] = useState<AtlasAssets | null>(null),
    [snap, setSnap] = useState<ResidentSnapshot | null>(null);
  const [digest, setDigest] = useState(""),
    [tick, setTick] = useState(1),
    [progress, setProgress] = useState(0),
    [visited, setVisited] = useState(0);
  const [metrics, setMetrics] = useState({
    frames: 0,
    drawCalls: 0,
    triangles: 0,
    libraryDrawn: 0,
    instances: 0,
  });
  const [itinerary, setItinerary] = useState<Visit[]>([
    { id: "barn", dwell: 3 },
    { id: "berries-1", dwell: 3 },
    { id: "berries-2", dwell: 3 },
  ]);
  const [selected, setSelected] = useState("school"),
    [search, setSearch] = useState(""),
    [pending, setPending] = useState<MissionPreview | null>(null);
  const [history, setHistory] = useState<MissionReceipt[]>([]),
    [persistent, setPersistent] = useState(true),
    [error, setError] = useState("");
  const [rate, setRate] = useState(1);
  const [reload, setReload] = useState(0),
    [resident, setResident] = useState<number | null>(null),
    [residentRequest, setResidentRequest] = useState<{
      agent: number;
      poiId: string;
      tick: number;
      code: number;
    } | null>(null);
  useEffect(() => {
    let disposed = false;
    let local: Session | null = null;
    const abort = new AbortController();
    const update = () => {
      if (disposed || !local) return;
      const p = local.flight.pose(),
        f = local.flight.progress();
      setDigest(p.digest);
      setTick(p.tick);
      setMetrics(local.view.metrics());
      setSnap(local.view.snapshot);
      if (f) {
        setProgress(f.executed / f.total);
        setVisited(f.completed);
      }
    };
    const save = (flight: AtlasFlight) => {
      try {
        localStorage.setItem(STORE_KEY, flight.serialize());
        if (!disposed) setPersistent(true);
      } catch {
        if (!disposed) setPersistent(false);
      }
    };
    const finish = (r: MissionReceipt) => {
      if (!local) return;
      if (local.view.sim)
        local.flight.annotateResident(r, local.view.sim.tickCount(), local.view.sim.hash());
      save(local.flight);
      if (disposed) return;
      setHistory(local.flight.history());
      setPending(null);
      setMode(r.status);
      setProgress(r.executedTicks / r.plannedTicks);
      setVisited(r.completedVisits.length);
      setStatus(
        r.status === "verified"
          ? "Flight verified"
          : "Flight interrupted · accepted prefix retained",
      );
      update();
    };
    async function init() {
      try {
        const a = await loadAtlasAssets(abort.signal, (s) => {
          if (!disposed) setStatus(s);
        });
        if (disposed) return;
        const flight = await AtlasFlight.create(a);
        let saved: string | null = null;
        try {
          saved = localStorage.getItem(STORE_KEY);
        } catch {
          if (!disposed) setPersistent(false);
        }
        if (saved) {
          setStatus("Replaying saved mission receipts");
          flight.restore(saved);
        }
        if (disposed || !canvas.current) return;
        setStatus("Opening the original Atlas renderer");
        const { AtlasView } = await import("@/lib/atlas/view");
        const view = await AtlasView.create(canvas.current, a, flight);
        if (disposed) {
          view.dispose();
          return;
        }
        local = { assets: a, flight, view };
        session.current = local;
        view.setPlaybackRate(1);
        setRate(1);
        setAssets(a);
        setHistory(flight.history());
        setSnap(view.snapshot);
        setDigest(flight.pose().digest);
        setTick(flight.pose().tick);
        setMode("ready");
        setStatus(
          flight.history().length
            ? "Ready · saved flights replay-verified"
            : "Ready · choose an expedition",
        );
        view.start(update, finish, (e) => {
          if (!disposed) {
            setError(msg(e));
            setMode("fault");
            setStatus("Execution halted");
            setPending(null);
            update();
          }
        });
      } catch (e) {
        if (!disposed) {
          setError(msg(e));
          setMode("fault");
          setStatus("Atlas could not be opened");
        }
      }
    }
    void init();
    return () => {
      disposed = true;
      abort.abort();
      if (local) {
        if (local.flight.running) {
          try {
            const r = local.flight.cancel();
            if (r) save(local.flight);
          } catch {
            /* No invalid receipt is saved. */
          }
        }
        local.view.dispose();
      }
      if (session.current === local) session.current = null;
    };
  }, [reload]);
  const editable = mode === "ready" || mode === "verified" || mode === "interrupted";
  function edit(next: Visit[]) {
    if (!editable) return;
    try {
      session.current?.flight.invalidate();
      session.current?.view.showPlan(null);
      setPending(null);
      setItinerary(next);
      setProgress(0);
      setVisited(0);
      setError("");
      setMode("ready");
      setStatus("Choose an expedition");
    } catch (e) {
      setError(msg(e));
    }
  }
  function preview() {
    const s = session.current;
    if (!s || !editable) return;
    try {
      setError("");
      const p = s.flight.preview(itinerary);
      s.view.showPlan(p);
      setPending(p);
      setStatus("Review exact flight · awaiting approval");
      setProgress(0);
      setVisited(0);
    } catch (e) {
      setPending(null);
      s.view.showPlan(null);
      setError(msg(e));
    }
  }
  function launch() {
    const s = session.current;
    if (!s || !pending || !editable) return;
    try {
      s.flight.approve(pending.id);
      setMode("flying");
      setStatus("Executing approved expedition");
      setError("");
    } catch (e) {
      setPending(null);
      setError(msg(e));
    }
  }
  function stop() {
    const s = session.current;
    if (!s || !s.flight.running) return;
    try {
      const r = s.flight.cancel();
      if (!r) return;
      if (s.view.sim) s.flight.annotateResident(r, s.view.sim.tickCount(), s.view.sim.hash());
      try {
        localStorage.setItem(STORE_KEY, s.flight.serialize());
        setPersistent(true);
      } catch {
        setPersistent(false);
      }
      setHistory(s.flight.history());
      setPending(null);
      setMode("interrupted");
      setStatus("Flight interrupted · accepted prefix retained");
      setProgress(r.executedTicks / r.plannedTicks);
      setVisited(r.completedVisits.length);
      setDigest(r.actualEnd);
    } catch (e) {
      setMode("fault");
      setError(msg(e));
    }
  }
  function reopen(discard: boolean) {
    if (discard)
      try {
        localStorage.removeItem(STORE_KEY);
      } catch {
        setPersistent(false);
      }
    setAssets(null);
    setHistory([]);
    setPending(null);
    setError("");
    setSnap(null);
    setDigest("");
    setMetrics({ frames: 0, drawCalls: 0, triangles: 0, libraryDrawn: 0, instances: 0 });
    setMode("loading");
    setProgress(0);
    setVisited(0);
    setReload((n) => n + 1);
  }
  function call() {
    if (!resident) return;
    try {
      const receipt = session.current?.view.callResident(resident, selected);
      if (receipt) setResidentRequest(receipt);
    } catch (e) {
      setError(msg(e));
    }
  }
  const currentResident = snap?.agents.find((a) => a.id === resident);
  const requestedResident =
    residentRequest && snap?.agents.find((a) => a.id === residentRequest.agent);
  const requestedPoi =
    residentRequest && assets?.destinations.find((d) => d.id === residentRequest.poiId)?.poi;
  const near = !!(
    residentRequest &&
    requestedResident &&
    requestedPoi &&
    snap &&
    snap.tick > residentRequest.tick &&
    Math.hypot(
      requestedResident.pos[0] - requestedPoi.pos[0],
      requestedResident.pos[2] - requestedPoi.pos[2],
    ) < 0.75
  );
  const choices = (assets?.destinations ?? []).filter(
    (d) =>
      label(d.label).toLowerCase().includes(search.toLowerCase()) ||
      d.poi.kind.includes(search.toLowerCase()),
  );
  const last = history.at(-1),
    worldPos = session.current ? toMeters(session.current.flight.pose().position) : null;
  return (
    <main className="atlas-explorer">
      <header className="atlas-header">
        <div className="atlas-brand">
          <Link to="/" className="atlas-back" aria-label="Back to Warpfield">
            ←
          </Link>
          <div>
            <span className="atlas-eyebrow">WARP FIELD / EXPEDITIONS</span>
            <h1>The Living Atlas</h1>
          </div>
        </div>
        <div className="atlas-head-detail">
          <span className="atlas-kicker">OMNIGENESIS × WARP FIELD</span>
          <span>{assets ? "Source verified" : "Preparing world"}</span>
        </div>
      </header>
      <div className="atlas-layout">
        <section className="atlas-stage" aria-label="Interactive Living Atlas world">
          <canvas ref={canvas} aria-label="Living Atlas three-dimensional scene" />
          <div className="atlas-stage-top">
            <span className="atlas-glass atlas-source">WORLD 01 · 96 M DIORAMA</span>
            <label className="atlas-glass atlas-quality">
              Quality{" "}
              <select
                aria-label="Render quality"
                defaultValue="auto"
                disabled={!assets}
                onChange={(e) =>
                  session.current?.view.setTier(
                    e.target.value === "auto"
                      ? innerWidth < 740
                        ? "low"
                        : "medium"
                      : (e.target.value as "low" | "medium" | "high"),
                  )
                }
              >
                <option value="auto">Auto</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </label>
          </div>
          {mode === "loading" || mode === "fault" ? (
            <div className="atlas-load">
              <div className="atlas-load-card">
                <span className="atlas-kicker">
                  {mode === "fault" ? "LOCAL AUTHORITY" : "WORLD INITIALIZATION"}
                </span>
                <h2>{status}</h2>
                {error ? <p role="alert">{error}</p> : <div className="atlas-loading-line" />}
                {mode === "fault" ? (
                  <div className="atlas-actions">
                    <button onClick={() => reopen(false)}>Retry</button>
                    <button onClick={() => reopen(true)}>Discard local history and retry</button>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
          <div className="atlas-view-tools atlas-glass" aria-label="World camera">
            <button disabled={!assets} onClick={() => session.current?.view.setCamera("hero_wide")}>
              World
            </button>
            <button disabled={!assets} onClick={() => session.current?.view.setCamera("aerial")}>
              Aerial route
            </button>
            <button disabled={!assets} onClick={() => session.current?.view.setCamera("follow")}>
              Follow craft
            </button>
            <select
              aria-label="Authored camera"
              defaultValue=""
              disabled={!assets}
              onChange={(e) => {
                if (e.target.value) session.current?.view.setCamera(e.target.value);
              }}
            >
              <option value="">Explore scene</option>
              {assets?.world.cameras.map((c) => (
                <option key={c.name} value={c.name}>
                  {label(c.name)}
                </option>
              ))}
            </select>
          </div>
          <div className="atlas-stage-bottom">
            <div className="atlas-glass atlas-live">
              <span className="atlas-live-dot" />
              {snap
                ? snap.agents.length + " simulated residents"
                : "Resident runtime unavailable"}{" "}
              · {assets?.world.stats.instances ?? 0} instances
            </div>
            <div className="atlas-glass atlas-pose">
              <span>
                FLIGHT {tick.toLocaleString("en-US")} / RESIDENT {snap?.tick ?? "—"}
              </span>
              <span data-testid="atlas-digest">{digest || "—"}</span>
              {worldPos ? <span>{worldPos.map((v) => v.toFixed(1)).join(" / ")} m</span> : null}
            </div>
          </div>
        </section>
        <aside className="atlas-sidebar" aria-label="Expedition planner">
          <div className="atlas-sidebar-title">
            <span className="atlas-kicker">EXPEDITION CONTROL</span>
            <h2>Explore the atlas</h2>
            <p>Choose places to inspect. Review the exact flight before authorizing it.</p>
          </div>
          <div className="atlas-status" role="status" data-testid="atlas-status">
            <span>{status}</span>
            {assets && metrics.frames > 0 ? <span data-testid="atlas-ready">LIVE</span> : null}
          </div>
          <section className="atlas-card">
            <div className="atlas-card-heading">
              <h3>Itinerary</h3>
              <span>{itinerary.length}/12 stops</span>
            </div>
            <div className="atlas-itinerary">
              {itinerary.map((v, i) => (
                <div className="atlas-stop" key={i + "-" + v.id}>
                  <span className="atlas-stop-no">{i + 1}</span>
                  <div>
                    <strong>{label(v.id)}</strong>
                    <small>{v.dwell} dwell ticks</small>
                  </div>
                  <button
                    disabled={!editable || i === 0}
                    aria-label={"Move " + v.id + " earlier"}
                    onClick={() => {
                      const a = [...itinerary];
                      [a[i - 1], a[i]] = [a[i], a[i - 1]];
                      edit(a);
                    }}
                  >
                    ↑
                  </button>
                  <button
                    disabled={!editable}
                    aria-label={"Remove " + v.id}
                    onClick={() => edit(itinerary.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
            <label className="atlas-label">
              Find a destination
              <input
                aria-label="Search destinations"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="School, waterfall, lab…"
              />
            </label>
            <div className="atlas-add">
              <select
                aria-label="Destination"
                value={choices.some((d) => d.id === selected) ? selected : ""}
                onChange={(e) => setSelected(e.target.value)}
                disabled={!editable || !assets}
              >
                <option value="">Select a place</option>
                {choices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {label(d.label)} · {label(d.poi.kind)}
                  </option>
                ))}
              </select>
              <button
                disabled={
                  !editable || !choices.some((d) => d.id === selected) || itinerary.length >= 12
                }
                onClick={() => edit([...itinerary, { id: selected, dwell: 3 }])}
              >
                Add
              </button>
            </div>
            <label className="atlas-label">
              Flight playback
              <select
                aria-label="Flight playback"
                value={rate}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  session.current?.view.setPlaybackRate(n);
                  setRate(n);
                }}
              >
                <option value={1}>1×</option>
                <option value={4}>4×</option>
              </select>
            </label>
            <p className="atlas-footnote">
              Survey altitude {atlasPin.altitude} m. Original POI locations, static geometry
              clearance. No landing.
            </p>
            <div className="atlas-actions">
              <button
                className="atlas-primary"
                disabled={!editable || itinerary.length === 0 || !assets}
                onClick={preview}
              >
                Preview expedition
              </button>
              {pending && editable ? (
                <button className="atlas-confirm" onClick={launch}>
                  Confirm flight
                </button>
              ) : null}
              {mode === "flying" ? (
                <button className="atlas-confirm" onClick={stop}>
                  Stop flight
                </button>
              ) : null}
            </div>
            {pending ? (
              <div className="atlas-proof" data-testid="atlas-preview">
                <span>
                  {pending.ticks} ticks · {(pending.ticks / 60).toFixed(2)} s
                </span>
                <span>{pending.work.toLocaleString("en-US")} candidate steps</span>
                <span>
                  Expected end <code>{pending.end}</code>
                </span>
              </div>
            ) : null}
            {mode === "flying" || mode === "verified" || mode === "interrupted" ? (
              <div className="atlas-progress">
                <progress value={progress} max={1} />
                <span>
                  {visited} completed stops · {Math.round(progress * 100)}%
                </span>
              </div>
            ) : null}
            {error && mode !== "fault" ? (
              <p role="alert" className="atlas-error">
                {error}
              </p>
            ) : null}
          </section>
          <section className="atlas-card">
            <div className="atlas-card-heading">
              <h3>Residents</h3>
              <span>{snap ? "OG-SIM / 30 HZ" : "Offline"}</span>
            </div>
            {snap ? (
              <>
                <label className="atlas-label">
                  Select resident
                  <select
                    aria-label="Resident"
                    value={resident ?? ""}
                    onChange={(e) => setResident(e.target.value ? Number(e.target.value) : null)}
                  >
                    <option value="">Choose resident</option>
                    {snap.agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} · {a.kind}
                      </option>
                    ))}
                  </select>
                </label>
                {currentResident ? (
                  <div className="atlas-resident">
                    <strong>{currentResident.name}</strong>
                    <span>
                      {label(currentResident.state)} · {label(currentResident.goal ?? "No goal")}
                    </span>
                    <button
                      onClick={call}
                      disabled={!assets?.destinations.some((d) => d.id === selected)}
                    >
                      Call to {label(selected)}
                    </button>
                  </div>
                ) : null}
                {residentRequest ? (
                  <p className="atlas-footnote" data-testid="resident-command">
                    {near
                      ? "Observed within 0.75 m of destination"
                      : "Call accepted · arrival not yet observed"}{" "}
                    · tick {residentRequest.tick}
                  </p>
                ) : null}
                <p className="atlas-footnote">
                  Live original simulation. Resident movement is not included in the static flight
                  collision certificate.
                </p>
              </>
            ) : (
              <p className="atlas-footnote">
                No substitute agents are rendered when the original resident runtime is unavailable.
              </p>
            )}
          </section>
          <section className="atlas-card">
            <div className="atlas-card-heading">
              <h3>Field journal</h3>
              <span>{history.length} records</span>
            </div>
            {last ? (
              <div data-testid="atlas-last-receipt" className="atlas-proof">
                <strong>
                  {last.status === "verified" ? "Verified flight" : "Interrupted flight"}
                </strong>
                <span>
                  {last.completedVisits.length}/{last.visits.length} visits · {last.executedTicks}{" "}
                  ticks
                </span>
                <code>{last.actualEnd}</code>
              </div>
            ) : (
              <p className="atlas-footnote">Your first accepted expedition will appear here.</p>
            )}
            <p className="atlas-footnote">
              {persistent
                ? "Local journal replays from the original authority on reopen."
                : "Storage unavailable; export your in-memory journal."}
            </p>
            <button
              disabled={!history.length}
              onClick={() =>
                download("living-atlas-journal.json", session.current?.flight.serialize() ?? "")
              }
            >
              Export journal
            </button>
          </section>
          <footer className="atlas-footer">
            <span>Source {atlasPin.worldRevision.slice(0, 8)}</span>
            <span
              data-testid="atlas-metrics"
              data-frames={metrics.frames}
              data-instances={metrics.instances}
              data-library-drawn={metrics.libraryDrawn}
              data-triangles={metrics.triangles}
            >
              {metrics.triangles.toLocaleString("en-US")} triangles
            </span>
          </footer>
        </aside>
      </div>
    </main>
  );
}
