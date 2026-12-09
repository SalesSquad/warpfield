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
import type { ResidentForecast } from "@/lib/atlas/resident-futures";
import type { SurveyForecast } from "@/lib/atlas/survey-futures";
import { remainingVisits, type GroundTask } from "@/lib/atlas/timeline";
import { AtlasCheckpoint } from "@/lib/atlas/checkpoint";
import { PlanLibrary } from "@/lib/atlas/plan-library";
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
    [groundTasks, setGroundTasks] = useState<GroundTask[]>([]);
  const [forecast, setForecast] = useState<ResidentForecast | null>(null);
  const [forecastBusy, setForecastBusy] = useState(false);
  const [adaptiveKernels, setAdaptiveKernels] = useState(false);
  const [forecastError, setForecastError] = useState("");
  const [surveyForecast, setSurveyForecast] = useState<SurveyForecast | null>(null);
  const [surveyBusy, setSurveyBusy] = useState(false);
  const [extendedSurvey, setExtendedSurvey] = useState(false);
  const [surveyError, setSurveyError] = useState<{ planId: string; message: string } | null>(null);
  const [savedPlans, setSavedPlans] = useState<Visit[][]>([]);
  const [planNotice, setPlanNotice] = useState("");
  const [ownsPlanWriter, setOwnsPlanWriter] = useState(false);
  const skipSave = useRef(false);
  const checkpointStore = useRef<AtlasCheckpoint | null>(null);
  const writer = useRef(false);
  function writeCheckpoint(raw: string) {
    if (!writer.current || !checkpointStore.current) throw Error("Checkpoint writer unavailable");
    checkpointStore.current.save(raw);
  }
  useEffect(() => {
    let disposed = false;
    let local: Session | null = null;
    let lastSave = 0;
    skipSave.current = false;
    const abort = new AbortController();
    let releaseWriter = () => {};
    const acquireWriter = async () => {
      // A single origin-wide writer prevents two tabs publishing competing manifests.
      if (!navigator.locks) return false;
      return new Promise<boolean>((resolve) => {
        void navigator.locks
          .request(STORE_KEY, { ifAvailable: true }, async (lock) => {
            if (!lock || disposed) {
              resolve(false);
              return;
            }
            await new Promise<void>((release) => {
              releaseWriter = release;
              resolve(true);
            });
          })
          .catch(() => resolve(false));
      });
    };
    const update = () => {
      if (disposed || !local) return;
      const p = local.flight.pose(),
        f = local.flight.progress();
      setDigest(p.digest);
      setTick(p.tick);
      setMetrics(local.view.metrics());
      setSnap(local.view.snapshot);
      setGroundTasks(local.view.timeline?.history() ?? []);
      if (!local.flight.running && performance.now() - lastSave > 5000) {
        lastSave = performance.now();
        save();
      }
      if (f) {
        setProgress(f.executed / f.total);
        setVisited(f.completed);
      }
    };
    const save = () => {
      if (!local || skipSave.current) return;
      try {
        writeCheckpoint(local.view.serialize());
        if (!disposed) setPersistent(true);
      } catch {
        if (!disposed) setPersistent(false);
      }
    };
    const finish = (r: MissionReceipt) => {
      if (!local) return;
      save();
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
        flight.enablePublishedCatalog();
        const ownsWriter = await acquireWriter();
        if (disposed) {
          releaseWriter();
          return;
        }
        writer.current = ownsWriter;
        setOwnsPlanWriter(ownsWriter);
        let restoredPlans: Visit[][] = [];
        try {
          restoredPlans = new PlanLibrary(localStorage).list();
          setSavedPlans(restoredPlans);
          setPlanNotice("");
        } catch {
          setSavedPlans([]);
          setPlanNotice("Saved itinerary library unavailable; clear it to start again.");
        }
        let saved: string | null = null;
        try {
          checkpointStore.current = new AtlasCheckpoint(localStorage, STORE_KEY);
        } catch {
          checkpointStore.current = null;
        }
        if (checkpointStore.current) saved = checkpointStore.current.load();
        if (!ownsWriter || !checkpointStore.current) setPersistent(false);
        if (saved) {
          setStatus("Replaying saved mission receipts");
          flight.restore(saved);
        }
        // The persisted library carries authored requests, never authority.
        // Prewarm a bounded MRU subset against the current replayed root.
        if (restoredPlans.length) {
          setStatus("Requalifying saved itineraries");
          flight.warmHints(restoredPlans);
        }
        if (disposed || !canvas.current) return;
        setStatus("Opening the original Atlas renderer");
        const { AtlasView } = await import("@/lib/atlas/view");
        const residentHistory = saved ? JSON.parse(saved).residentTimeline : undefined;
        const view = await AtlasView.create(canvas.current, a, flight, residentHistory);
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
        setGroundTasks(view.timeline?.history() ?? []);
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
    const checkpoint = () => {
      if (!local || skipSave.current) return;
      try {
        if (local.flight.running) local.view.cancelFlight();
        save();
      } catch {
        /* Preserve last valid checkpoint. */
      }
    };
    window.addEventListener("pagehide", checkpoint);
    void init();
    return () => {
      disposed = true;
      abort.abort();
      window.removeEventListener("pagehide", checkpoint);
      if (local) {
        checkpoint();
        local.view.dispose();
      }
      if (session.current === local) session.current = null;
      writer.current = false;
      setOwnsPlanWriter(false);
      checkpointStore.current = null;
      releaseWriter();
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
  function changeSavedPlans(action: "save" | "forget" | "clear", visits?: Visit[]) {
    if (!editable || !writer.current) return;
    try {
      const library = new PlanLibrary(localStorage);
      const next =
        action === "clear"
          ? library.clear()
          : action === "save"
            ? library.remember(visits!)
            : library.forget(visits!);
      setSavedPlans(next);
      setPlanNotice(
        action === "save"
          ? "Itinerary saved. Reopen to compile again at the current flight state."
          : "Saved itinerary library updated.",
      );
    } catch (e) {
      setPlanNotice(msg(e));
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
      setSurveyForecast(null);
      setSurveyError(null);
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
      s.view.approve(pending);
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
      const r = s.view.cancelFlight();
      if (!r) return;
      try {
        writeCheckpoint(s.view.serialize());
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
    skipSave.current = true;
    setGroundTasks([]);
    setForecast(null);
    setForecastBusy(false);
    setForecastError("");
    setSurveyForecast(null);
    setSurveyBusy(false);
    setSurveyError(null);
    if (discard)
      try {
        if (!writer.current || !checkpointStore.current)
          throw Error("Checkpoint writer unavailable");
        checkpointStore.current.discard();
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
  async function compareSurveyFutures(sameCapture = false) {
    const s = session.current,
      p = pending;
    if (!s || !p || forecastBusy || surveyBusy || !editable) return;
    const extended = sameCapture
      ? !surveyForecast?.alternatives.some((a) => a.delayTicks === 360)
      : extendedSurvey;
    if (sameCapture) setExtendedSurvey(extended);
    setSurveyForecast(null);
    setSurveyError(null);
    setSurveyBusy(true);
    try {
      const result = await s.view.previewSurvey(
        p,
        extended ? [0, 120, 240, 360] : [0, 120, 240],
        sameCapture,
      );
      if (session.current === s) setSurveyForecast(result);
    } catch (e) {
      if (session.current === s) setSurveyError({ planId: p.id, message: msg(e) });
    } finally {
      if (session.current === s) setSurveyBusy(false);
    }
  }
  async function compareResidentFutures() {
    const s = session.current;
    if (!s || resident === null || forecastBusy || surveyBusy || !editable) return;
    setForecast(null);
    setForecastError("");
    setForecastBusy(true);
    try {
      const result = await s.view.previewResident(resident, selected, adaptiveKernels);
      if (session.current === s) setForecast(result);
    } catch (e) {
      if (session.current === s) setForecastError(msg(e));
    } finally {
      if (session.current === s) setForecastBusy(false);
    }
  }
  function call() {
    if (!resident) return;
    try {
      const s = session.current;
      if (!s) return;
      s.view.callResident(resident, selected);
      setGroundTasks(s.view.timeline?.history() ?? []);
      try {
        writeCheckpoint(s.view.serialize());
        setPersistent(true);
      } catch {
        setPersistent(false);
      }
      setError("");
    } catch (e) {
      setError(msg(e));
    }
  }
  function dispatchSurvey() {
    try {
      const s = session.current,
        r = history.at(-1);
      if (!s || !r) return;
      s.view.dispatchSurvey(r.id);
      setGroundTasks(s.view.timeline?.history() ?? []);
      try {
        writeCheckpoint(s.view.serialize());
        setPersistent(true);
      } catch {
        setPersistent(false);
      }
      setError("");
    } catch (e) {
      setError(msg(e));
    }
  }
  const currentResident = snap?.agents.find((a) => a.id === resident);
  const choices = (assets?.destinations ?? []).filter(
    (d) =>
      label(d.label).toLowerCase().includes(search.toLowerCase()) ||
      d.poi.kind.includes(search.toLowerCase()),
  );
  const last = history.at(-1),
    suffix = last?.status === "interrupted" ? remainingVisits(last) : [],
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
                    <label className="atlas-dwell">
                      Dwell
                      <select
                        aria-label={`Dwell ticks for stop ${i + 1}`}
                        value={v.dwell}
                        disabled={!editable}
                        onChange={(e) => {
                          const dwell = Number(e.target.value);
                          if (Number.isSafeInteger(dwell) && dwell >= 1 && dwell <= 480)
                            edit(itinerary.map((stop, j) => (j === i ? { ...stop, dwell } : stop)));
                        }}
                      >
                        {[...new Set([1, 3, 12, 60, 120, 480, v.dwell])]
                          .sort((a, b) => a - b)
                          .map((ticks) => (
                            <option key={ticks} value={ticks}>
                              {ticks} ticks
                            </option>
                          ))}
                      </select>
                    </label>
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
            <div className="atlas-proof" data-testid="atlas-plan-library">
              <strong>Saved itineraries · {savedPlans.length}/16</strong>
              <small>
                Requests only. Each reopened itinerary needs a new exact preview and approval.
              </small>
              <div className="atlas-actions">
                <button
                  disabled={!editable || !ownsPlanWriter || !pending}
                  onClick={() => pending && changeSavedPlans("save", pending.visits)}
                >
                  Save preview itinerary
                </button>
                <button
                  disabled={!editable || !ownsPlanWriter}
                  onClick={() => changeSavedPlans("clear")}
                >
                  Clear saved itineraries
                </button>
              </div>
              {savedPlans.map((plan, i) => (
                <div key={JSON.stringify(plan)} className="atlas-actions">
                  <button
                    disabled={!editable}
                    onClick={() => edit(plan)}
                    aria-label={"Reopen saved itinerary " + (i + 1)}
                  >
                    {plan.map((v) => label(v.id)).join(" · ")}
                  </button>
                  <button
                    disabled={!editable || !ownsPlanWriter}
                    onClick={() => changeSavedPlans("forget", plan)}
                    aria-label={"Forget saved itinerary " + (i + 1)}
                  >
                    Remove
                  </button>
                </div>
              ))}
              {planNotice ? <small role="status">{planNotice}</small> : null}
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
            {suffix.length && editable ? (
              <button data-testid="atlas-resume" onClick={() => edit(suffix)}>
                Resume {suffix.length} unfinished stops
              </button>
            ) : null}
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
                <span>
                  {(pending.work - pending.reusedWork).toLocaleString("en-US")} newly simulated
                  candidate steps
                </span>
                {pending.reusedVisits > 0 ? (
                  <span data-testid="atlas-reused-work">
                    {pending.reusedVisits} verified reused stops ·{" "}
                    {pending.reusedWork.toLocaleString("en-US")} candidate steps reused
                  </span>
                ) : null}
                <span>
                  Expected end <code>{pending.end}</code>
                </span>
                {snap && editable ? (
                  <>
                    <label>
                      <input
                        type="checkbox"
                        checked={extendedSurvey}
                        disabled={surveyBusy || forecastBusy}
                        onChange={(e) => {
                          setExtendedSurvey(e.target.checked);
                          setSurveyForecast(null);
                          setSurveyError(null);
                        }}
                      />{" "}
                      Include 12-second dispatch delay
                    </label>
                    <button
                      data-testid="atlas-survey-forecast"
                      disabled={surveyBusy || forecastBusy}
                      onClick={() => void compareSurveyFutures()}
                    >
                      {surveyBusy ? "Comparing joint survey…" : "Compare flight and ground survey"}
                    </button>
                  </>
                ) : null}
                {editable && surveyError?.planId === pending.id ? (
                  <p role="alert">{surveyError.message}</p>
                ) : null}
                {editable &&
                surveyForecast?.planId === pending.id &&
                surveyForecast.flightEnd === pending.end ? (
                  <div
                    className="atlas-proof"
                    data-testid="atlas-survey-forecast-result"
                    role="status"
                  >
                    <strong>Isolated expedition forecast</strong>
                    <span>
                      Captured tick {surveyForecast.rootTick} · compare outcomes 16 s after
                      predicted flight completion.
                    </span>
                    <span>
                      Private flight replay and exact resident replay. No dispatch or approval.
                    </span>
                    {surveyForecast.alternatives.map((a) => (
                      <div className="atlas-survey-alternative" key={a.delayTicks}>
                        <strong>
                          {a.delayTicks === 0
                            ? "Dispatch immediately"
                            : "Wait " + a.delayTicks / 30 + " s"}
                          : {a.arrived}/{a.total} arrived
                        </strong>
                        {a.assignments.map((x) => (
                          <span key={x.task.id}>
                            Resident {x.assignment.agent} · {label(x.assignment.poiId)} ·{" "}
                            {label(x.task.status)}
                          </span>
                        ))}
                      </div>
                    ))}
                    <small>
                      {surveyForecast.exactBoundaries} exact state boundaries{" "}
                      {surveyForecast.memory?.reusedAlternatives ? "covered" : "compared"} ·{" "}
                      {surveyForecast.sharedResidentTicks} shared waiting ticks reused.
                      {surveyForecast.memory?.reusedAlternatives
                        ? ` · ${surveyForecast.memory.reusedAlternatives} previously verified alternatives · ${surveyForecast.memory.freshBoundaries} fresh comparisons`
                        : ""}
                    </small>
                    <button
                      data-testid="atlas-survey-recompare"
                      disabled={surveyBusy || forecastBusy}
                      onClick={() => void compareSurveyFutures(true)}
                    >
                      {surveyForecast.alternatives.some((a) => a.delayTicks === 360)
                        ? "Remove 12-second delay"
                        : "Add 12-second delay"}{" "}
                      on same captured state
                    </button>
                  </div>
                ) : null}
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
                    {snap.agents
                      .filter((a) => a.kind === "villager")
                      .map((a) => (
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
                      disabled={
                        !editable ||
                        !assets?.destinations.some((d) => d.id === selected) ||
                        groundTasks.some((t) => t.agent === resident && t.status === "traveling")
                      }
                    >
                      Call to {label(selected)}
                    </button>
                    <label>
                      <input
                        type="checkbox"
                        checked={adaptiveKernels}
                        disabled={forecastBusy || surveyBusy}
                        onChange={(e) => {
                          setAdaptiveKernels(e.target.checked);
                          setForecast(null);
                          setForecastError("");
                        }}
                      />{" "}
                      Tune compute kernels (extra comparison work)
                    </label>
                    <button
                      data-testid="atlas-resident-forecast"
                      onClick={() => void compareResidentFutures()}
                      disabled={
                        forecastBusy ||
                        surveyBusy ||
                        !editable ||
                        !assets?.destinations.some((d) => d.id === selected) ||
                        groundTasks.some((t) => t.agent === resident && t.status === "traveling")
                      }
                    >
                      {forecastBusy ? "Comparing futures…" : "Compare possible futures"}
                    </button>
                  </div>
                ) : null}
                {forecastError ? <p role="alert">{forecastError}</p> : null}
                {forecast ? (
                  <div className="atlas-proof" data-testid="atlas-forecast-result" role="status">
                    <strong>Isolated forecast · 16 seconds</strong>
                    <span>
                      Resident {forecast.agent} · {label(forecast.destination)} · captured tick{" "}
                      {forecast.rootTick}
                    </span>
                    <span>Historical snapshot only; no live commands or approval.</span>
                    {forecast.alternatives.map((a) => (
                      <span key={a.label}>
                        {a.label}: {a.distance.toFixed(2)} m from target
                        {a.arrivedEvent ? " · call arrival event observed" : ""}
                      </span>
                    ))}
                    <small>
                      Exact replay verified · {forecast.reusedTicks} shared ticks reused
                      {forecast.predictionEngine === "component-path"
                        ? ` · ${forecast.pathsReused} path searches reused`
                        : ""}
                      {forecast.kernelSelection?.status === "calibrating"
                        ? " · comparing compute kernels"
                        : forecast.kernelSelection?.status === "selected"
                          ? " · measured kernel selected"
                          : forecast.kernelSelection?.status === "inconclusive"
                            ? " · existing kernel retained"
                            : ""}
                      {forecast.rootReused ? " · exact prior state reused" : ""}
                      {forecast.verificationReusedTicks > 0
                        ? ` · ${forecast.verificationReusedTicks} previously verified ticks`
                        : ""}
                    </small>
                  </div>
                ) : null}
                {last && last.completedVisits.length > 0 && editable ? (
                  <button
                    data-testid="atlas-ground-dispatch"
                    onClick={dispatchSurvey}
                    disabled={last.completedVisits.every((id) =>
                      groundTasks.some((t) => t.survey?.missionId === last.id && t.poiId === id),
                    )}
                  >
                    Dispatch surveyed-site checks
                  </button>
                ) : null}
                {groundTasks.length ? (
                  <div data-testid="resident-command" className="atlas-resident-task-list">
                    {groundTasks
                      .slice(-8)
                      .reverse()
                      .map((t) => (
                        <div key={t.id} className="atlas-proof">
                          <strong>
                            {snap.agents.find((a) => a.id === t.agent)?.name ?? t.agent} →{" "}
                            {label(t.poiId)}
                          </strong>
                          <span>
                            {t.status === "arrived"
                              ? "Arrival verified"
                              : t.status === "traveling"
                                ? "Call accepted · en route"
                                : t.status === "off-target"
                                  ? "Call completed outside tolerance"
                                  : "Arrival not verified by deadline"}
                          </span>
                          {t.survey ? (
                            <small>
                              Survey {t.survey.missionId} · {t.survey.flightDigest}
                            </small>
                          ) : null}
                          <small>
                            Issued at tick {t.tick}
                            {t.observed
                              ? " · observed " +
                                t.observed.tick +
                                " · " +
                                t.observed.distance.toFixed(2) +
                                " m"
                              : ""}
                          </small>
                        </div>
                      ))}
                  </div>
                ) : null}
                <p className="atlas-footnote">
                  Original residents and flight share a deterministic clock during expeditions.
                  Joint history is replayed after reload. Resident movement is not included in the
                  static flight collision certificate.
                  {session.current?.view.timeline?.exhausted
                    ? " Resident timeline is full; export and reopen."
                    : ""}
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
                download("living-atlas-journal.json", session.current?.view.serialize() ?? "")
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
