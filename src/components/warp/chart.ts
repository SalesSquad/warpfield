export type Mood = "amber" | "ice" | "violet";

export type Sample = { x: number; y: number; mood: Mood };

export type Place = {
  id: string;
  sector: string;
  line: string;
  mood: Mood;
  x: number;
  y: number;
};

export function buildChartExport(samples: Sample[], places: Place[], entry: string) {
  return {
    schema: "warpfield.flight-chart/v1",
    samples: samples.filter(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))
      .map(({ x, y, mood }) => ({ x, y, mood })),
    places: places.filter(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))
      .map(({ sector, line, mood, x, y }) => ({ sector, line, mood, x, y })),
    entry,
  };
}

export type LogBrief = {
  places: { sector: string; mood: Mood; line: string }[];
  course: string;
};

const KEY = "warpfield-chart-v1";
const MAX_SAMPLES = 480;
const MAX_PLACES = 24;

function isMood(v: unknown): v is Mood {
  return v === "amber" || v === "ice" || v === "violet";
}

function decimate(samples: Sample[]): Sample[] {
  if (samples.length <= 360) return samples;
  const keep: Sample[] = [];
  const head = samples.length - 180;
  for (let i = 0; i < head; i += 2) {
    const sample = samples[i];
    if (sample) keep.push(sample);
  }
  for (let i = head; i < samples.length; i++) {
    const sample = samples[i];
    if (sample) keep.push(sample);
  }
  return keep;
}

export function moodCourse(samples: Sample[]): string {
  const runs: Mood[] = [];
  for (const sample of samples) {
    if (runs[runs.length - 1] !== sample.mood) runs.push(sample.mood);
  }
  return runs.join(" then ") || "unnamed";
}

export class FlightRecorder {
  x = 0;
  y = 0;
  samples: Sample[] = [];
  places: Place[] = [];
  entry = "";
  private acc = 0;
  private authorityPosition: [number, number, number] | null = null;
  private mood: Mood = "amber";
  dirty = false;

  static load(): FlightRecorder {
    const recorder = new FlightRecorder();
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return recorder;
      const parsed = JSON.parse(raw) as Partial<FlightRecorder>;
      if (typeof parsed.x === "number" && Number.isFinite(parsed.x)) recorder.x = parsed.x;
      if (typeof parsed.y === "number" && Number.isFinite(parsed.y)) recorder.y = parsed.y;
      if (typeof parsed.entry === "string") recorder.entry = parsed.entry.slice(0, 600);
      if (Array.isArray(parsed.samples)) {
        recorder.samples = parsed.samples
          .filter(
            (s): s is Sample =>
              !!s && typeof s.x === "number" && typeof s.y === "number" && isMood(s.mood),
          )
          .slice(-MAX_SAMPLES);
      }
      if (Array.isArray(parsed.places)) {
        recorder.places = parsed.places
          .filter(
            (p): p is Place =>
              !!p &&
              typeof p.id === "string" &&
              typeof p.sector === "string" &&
              typeof p.line === "string" &&
              typeof p.x === "number" &&
              typeof p.y === "number" &&
              isMood(p.mood),
          )
          .slice(-MAX_PLACES);
      }
    } catch {
      /* ignore a broken chart */
    }
    return recorder;
  }

  setMood(mood: Mood): void {
    this.mood = mood;
  }

  recordAuthority(dt: number, position: [number, number, number]): boolean {
    const previous = this.authorityPosition;
    this.authorityPosition = [...position];
    if (previous) {
      this.x += ((position[0] - previous[0]) / 1024) * 0.0025;
      this.y += ((position[1] - previous[1]) / 1024) * 0.0025;
    }
    this.acc += dt;
    if (this.acc < 0.4) return false;
    this.acc = 0;
    const last = this.samples[this.samples.length - 1];
    if (last) {
      const dx = this.x - last.x;
      const dy = this.y - last.y;
      if (dx * dx + dy * dy < 0.0008 && last.mood === this.mood) return false;
    }
    this.samples.push({ x: this.x, y: this.y, mood: this.mood });
    if (this.samples.length > MAX_SAMPLES) this.samples = decimate(this.samples);
    this.dirty = true;
    return true;
  }

  dropPlace(
    sector: string,
    line: string,
    mood: Mood,
    endPosition?: [number, number, number],
  ): Place {
    this.mood = mood;
    const place: Place = {
      id: `${Date.now().toString(36)}-${this.places.length}`,
      sector,
      line,
      mood,
      x:
        this.x +
        (endPosition && this.authorityPosition
          ? ((endPosition[0] - this.authorityPosition[0]) / 1024) * 0.0025
          : 0),
      y:
        this.y +
        (endPosition && this.authorityPosition
          ? ((endPosition[1] - this.authorityPosition[1]) / 1024) * 0.0025
          : 0),
    };
    const prev = this.places[this.places.length - 1];
    if (prev && prev.sector === place.sector) {
      const dx = prev.x - place.x;
      const dy = prev.y - place.y;
      if (dx * dx + dy * dy < 0.04) return prev;
    }
    this.places.push(place);
    if (this.places.length > MAX_PLACES) this.places.shift();
    this.dirty = true;
    this.save();
    return place;
  }

  setEntry(entry: string): void {
    this.entry = entry.slice(0, 600);
    this.dirty = true;
    this.save();
  }

  brief(): LogBrief {
    return {
      places: this.places.map((place) => ({
        sector: place.sector,
        mood: place.mood,
        line: place.line,
      })),
      course: moodCourse(this.samples),
    };
  }

  clear(): void {
    this.x = 0;
    this.y = 0;
    this.samples = [];
    this.places = [];
    this.entry = "";
    this.acc = 0;
    this.authorityPosition = null;
    this.mood = "amber";
    this.dirty = false;
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* private mode */
    }
  }

  save(): void {
    this.dirty = false;
    try {
      localStorage.setItem(
        KEY,
        JSON.stringify({
          x: this.x,
          y: this.y,
          samples: this.samples,
          places: this.places,
          entry: this.entry,
        }),
      );
    } catch {
      /* private mode */
    }
  }
}
