import { buildChartExport, type Place, type Sample } from "./chart";

const MOOD_CLASS = {
  amber: "is-amber",
  ice: "is-ice",
  violet: "is-violet",
} as const;

type Props = {
  tick: number;
  samples: Sample[];
  places: Place[];
  entry: string;
  busy: boolean;
  error: string;
  onClose: () => void;
  onWrite: () => void;
  onClear: () => void;
};

export function ChartSheet({
  tick,
  samples,
  places,
  entry,
  busy,
  error,
  onClose,
  onWrite,
  onClear,
}: Props) {
  const drawn = layout(samples, places);
  const flown = samples.length > 1;
  function download() {
    const blob = new Blob([JSON.stringify(buildChartExport(samples, places, entry), null, 2)],
      { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "warpfield-flight-chart.json";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <div className="chart-layer" data-ui role="presentation" onClick={onClose}>
      <section
        className="chart-panel"
        data-rev={tick}
        role="dialog"
        aria-label="Flight chart"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="chart-head">
          <div>
            <h2>Chart</h2>
            <p>{places.length === 0 ? "No named sectors yet" : `${places.length} places`}</p>
          </div>
          <button type="button" className="text-btn" onClick={onClose}>
            Close
          </button>
        </header>
        <svg className="chart-svg" viewBox="0 0 800 460" role="img" aria-label="Course you flew">
          <rect width="800" height="460" className="chart-void" />
          {drawn.segments.map((segment, index) => (
            <polyline
              key={index}
              className={`chart-trace ${MOOD_CLASS[segment.mood]}`}
              points={segment.points}
              fill="none"
            />
          ))}
          {drawn.places.map((place) => (
            <g key={place.id} className={MOOD_CLASS[place.mood]}>
              <circle className="chart-mark" cx={place.px} cy={place.py} r="4.5" />
              <text className="chart-label" x={place.px + 8} y={place.py - 8}>
                {place.sector}
              </text>
            </g>
          ))}
          {drawn.here ? (
            <g className="chart-here">
              <circle cx={drawn.here[0]} cy={drawn.here[1]} r="3" />
            </g>
          ) : null}
        </svg>
        {places.length > 0 ? (
          <ul className="place-row">
            {places.map((place) => (
              <li key={place.id} className={MOOD_CLASS[place.mood]}>
                {place.sector}
              </li>
            ))}
          </ul>
        ) : (
          <p className="chart-empty">
            Fly, then ask navigation for a sector. Only those places are written here.
          </p>
        )}
        {entry ? <p className="chart-entry">{entry}</p> : null}
        {error ? (
          <p className="chart-error" role="status">
            {error}
          </p>
        ) : null}
        <footer className="chart-actions">
          <button type="button" className="log-btn" disabled={!flown || busy} onClick={onWrite}>
            {busy ? "Listening" : "Write the log"}
          </button>
          <button type="button" className="text-btn" onClick={download} disabled={!samples.length && !places.length}>
            Download chart
          </button>
          <button type="button" className="text-btn" onClick={onClear} disabled={busy}>
            Clear
          </button>
        </footer>
      </section>
    </div>
  );
}

function layout(samples: Sample[], places: Place[]) {
  const pts = samples.length > 0 ? samples : [{ x: 0, y: 0, mood: "amber" as const }];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const consider = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const point of pts) consider(point.x, point.y);
  for (const place of places) consider(place.x, place.y);
  if (!Number.isFinite(minX)) {
    minX = -1;
    maxX = 1;
    minY = -1;
    maxY = 1;
  }
  if (maxX - minX < 0.35) {
    minX -= 0.4;
    maxX += 0.4;
  }
  if (maxY - minY < 0.35) {
    minY -= 0.4;
    maxY += 0.4;
  }
  const pad = 46;
  const width = 800 - pad * 2;
  const height = 460 - pad * 2;
  const scale = Math.min(width / (maxX - minX), height / (maxY - minY));
  const usedW = (maxX - minX) * scale;
  const usedH = (maxY - minY) * scale;
  const ox = pad + (width - usedW) / 2;
  const oy = pad + (height - usedH) / 2;
  const map = (x: number, y: number): [number, number] => [
    ox + (x - minX) * scale,
    460 - (oy + (y - minY) * scale),
  ];
  const segments: { mood: Sample["mood"]; points: string }[] = [];
  for (const sample of samples) {
    const [px, py] = map(sample.x, sample.y);
    const bit = `${px.toFixed(1)},${py.toFixed(1)}`;
    const last = segments[segments.length - 1];
    if (!last || last.mood !== sample.mood) segments.push({ mood: sample.mood, points: bit });
    else last.points += ` ${bit}`;
  }
  const labeled = places.map((place, index) => {
    const [px, py] = map(place.x, place.y);
    let nudge = 0;
    for (let i = 0; i < index; i++) {
      const other = places[i];
      if (!other) continue;
      const [ox2, oy2] = map(other.x, other.y);
      if (Math.hypot(px - ox2, py - oy2) < 36) nudge += 14;
    }
    return { ...place, px, py: py + nudge };
  });
  const tail = samples[samples.length - 1];
  const here = tail ? map(tail.x, tail.y) : null;
  return { segments, places: labeled, here };
}
