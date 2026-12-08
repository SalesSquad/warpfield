type StoragePort = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Header = Record<string, unknown>;
type Part = { key: string; text: string };
type Split = { flight: Header; receipts: unknown[]; resident?: Header; events: unknown[] };
const SCHEMA = "warpfield.atlas.checkpoint/v2";
const HISTORY = "warpfield.atlas.history/v1";
const MAX = 250000;
const object = (v: unknown): v is Header => !!v && typeof v === "object" && !Array.isArray(v);
const parse = (s: string): Header => {
  if (s.length > MAX) throw Error("Checkpoint too large");
  const x: unknown = JSON.parse(s);
  if (!object(x)) throw Error("Invalid checkpoint object");
  return x;
};
function split(raw: string): Split {
  const x = parse(raw);
  const { receipts, residentTimeline, ...flight } = x;
  if (flight.schema !== HISTORY || !Array.isArray(receipts) || receipts.length > 24)
    throw Error("Invalid checkpoint history");
  if (residentTimeline === undefined) return { flight, receipts, events: [] };
  if (!object(residentTimeline)) throw Error("Invalid resident checkpoint");
  const { events, ...resident } = residentTimeline;
  if (
    resident.schema !== "warpfield.atlas.resident-replay/v1" ||
    !Array.isArray(events) ||
    events.length > 256
  )
    throw Error("Invalid resident checkpoint history");
  return { flight, receipts, resident, events };
}
function join(s: Split): string {
  const raw = JSON.stringify({
    ...s.flight,
    receipts: s.receipts,
    ...(s.resident ? { residentTimeline: { ...s.resident, events: s.events } } : {}),
  });
  split(raw);
  return raw;
}
/** Browser-local immutable journal parts. The existing root key is the sole
 * commit point. Never delete parts referenced by an earlier manifest during a
 * save; a reader can finish reading its old revision. Replay of reconstructed
 * data remains mandatory at the WASM authority boundary. */
export class AtlasCheckpoint {
  private root: string | null;
  private receipts: Part[] = [];
  private events: Part[] = [];
  private readonly prefix: string;
  private readonly storage: StoragePort;
  private readonly key: string;
  private readonly id: () => string;
  constructor(storage: StoragePort, key: string, id: () => string = () => crypto.randomUUID()) {
    this.storage = storage;
    this.key = key;
    this.id = id;
    this.prefix = "warpfield.atlas.parts.v2." + key + ".";
    this.root = storage.getItem(key);
  }
  load(): string | null {
    if (this.root === null) return null;
    const m = parse(this.root);
    if (m.schema !== SCHEMA) {
      split(this.root);
      return this.root;
    }
    const parts = (refs: unknown, limit: number): Part[] => {
      if (!Array.isArray(refs) || refs.length > limit || new Set(refs).size !== refs.length)
        throw Error("Invalid checkpoint part list");
      return refs.map((id: unknown) => {
        if (typeof id !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(id))
          throw Error("Invalid checkpoint part identity");
        const key = this.prefix + id;
        const text = this.storage.getItem(key);
        if (text === null || text.length > MAX) throw Error("Missing checkpoint part");
        JSON.parse(text);
        return { key, text };
      });
    };
    if (!object(m.flight) || (m.resident !== undefined && !object(m.resident)))
      throw Error("Invalid checkpoint manifest");
    const receipts = parts(m.receipts, 24),
      events = parts(m.events, 256);
    if (events.length && !m.resident) throw Error("Resident checkpoint missing");
    const raw = join({
      flight: m.flight,
      receipts: receipts.map((p) => JSON.parse(p.text)),
      resident: m.resident,
      events: events.map((p) => JSON.parse(p.text)),
    });
    this.receipts = receipts;
    this.events = events;
    return raw;
  }
  save(raw: string): { newParts: number; reusedParts: number; rootWritten: boolean } {
    const next = split(raw);
    if (this.storage.getItem(this.key) !== this.root)
      throw Error("Checkpoint changed in another session; reopen");
    const created: string[] = [];
    let reusedParts = 0;
    const persist = (values: unknown[], previous: Part[]): Part[] => {
      // An accepted history is append-only. Reject rewrites instead of silently
      // replacing an already-published receipt or event.
      if (values.length < previous.length) throw Error("Checkpoint history truncated");
      return values.map((value, i) => {
        const text = JSON.stringify(value);
        const old = previous[i];
        if (old) {
          if (old.text !== text || this.storage.getItem(old.key) !== text)
            throw Error("Checkpoint history changed");
          reusedParts++;
          return old;
        }
        const suffix = this.id();
        if (!/^[a-zA-Z0-9-]{1,80}$/.test(suffix)) throw Error("Invalid checkpoint identifier");
        const key = this.prefix + suffix;
        if (this.storage.getItem(key) !== null) throw Error("Checkpoint part already exists");
        this.storage.setItem(key, text);
        created.push(key);
        if (this.storage.getItem(key) !== text) throw Error("Checkpoint part write mismatch");
        return { key, text };
      });
    };
    try {
      const receipts = persist(next.receipts, this.receipts);
      const events = persist(next.events, this.events);
      const root = JSON.stringify({
        schema: SCHEMA,
        flight: next.flight,
        ...(next.resident ? { resident: next.resident } : {}),
        receipts: receipts.map((p) => p.key.slice(this.prefix.length)),
        events: events.map((p) => p.key.slice(this.prefix.length)),
      });
      if (root.length > MAX) throw Error("Checkpoint manifest too large");
      if (this.storage.getItem(this.key) !== this.root)
        throw Error("Checkpoint changed in another session; reopen");
      const rootWritten = root !== this.root;
      if (rootWritten) this.storage.setItem(this.key, root);
      this.root = root;
      this.receipts = receipts;
      this.events = events;
      return { newParts: created.length, reusedParts, rootWritten };
    } catch (e) {
      // No new manifest was published by this writer. Only our unique new keys
      // can be removed; previous committed state stays untouched.
      for (const key of created)
        try {
          this.storage.removeItem(key);
        } catch {
          /* quota or unavailable */
        }
      throw e;
    }
  }
  discard(): void {
    if (this.storage.getItem(this.key) !== this.root)
      throw Error("Checkpoint changed in another session; reopen");
    this.storage.removeItem(this.key);
    this.root = null;
    // Explicit discard ends this history. Other old/orphan parts are not
    // removed by a save; delete only this manifest's known records here.
    for (const p of [...this.receipts, ...this.events]) {
      try {
        this.storage.removeItem(p.key);
      } catch {
        /* unreachable orphan */
      }
    }
    this.receipts = [];
    this.events = [];
  }
}
