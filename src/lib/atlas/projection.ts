/** A presentation-only projection of an owned resident simulation.
 * The authoritative tick and explicit same-tick command invalidation are the
 * revision keys; no simulation ticks, commands or rendering decisions are skipped.
 */
export class ResidentProjection<T extends { tick: number }> {
  private cached: T | null = null;
  private dirty = true;
  private readonly source: { tickCount(): number; snapshot(): T };
  constructor(source: { tickCount(): number; snapshot(): T }) {
    this.source = source;
  }

  invalidate() {
    this.dirty = true;
  }

  read(): { snapshot: T; changed: boolean } {
    const tick = this.source.tickCount();
    if (!Number.isSafeInteger(tick) || tick < 0) throw Error("Invalid resident tick");
    if (!this.dirty && this.cached?.tick === tick)
      return { snapshot: this.cached, changed: false };
    const next = this.source.snapshot();
    if (next.tick !== tick) throw Error("Resident projection clock divergence");
    this.cached = next;
    this.dirty = false;
    return { snapshot: next, changed: true };
  }
}
