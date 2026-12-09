import { equalStateBytes, type ResidentResult, type ResidentWork } from "./resident-dag.mjs";

export type KernelRoute = "original" | "component-path";
export type KernelSelection = {
  status: "calibrating" | "selected" | "inconclusive" | "single-route";
  next: KernelRoute;
  samples: number;
  probes: number;
};

/** One source-bound, worker-local calibration; no cross-device timing,
 * persistence, authorization or speculative promotion. */
export class KernelSelector {
  #samples: { original: number; component: number }[] = [];
  #probes = 0;
  #state: KernelSelection["status"] = "calibrating";
  #next: KernelRoute = "component-path";

  get selection(): KernelSelection {
    return {
      status: this.#state,
      next: this.#next,
      samples: this.#samples.length,
      probes: this.#probes,
    };
  }
  /** Call only after both predictions and independent original replay pass.
   * Comparable fresh work is required; timer resolution or cache-only hits
   * must not be interpreted as a speedup. At most four paired requests. */
  observe(originalMs: number, componentMs: number, comparable: boolean): KernelSelection {
    if (this.#state !== "calibrating") throw Error("Kernel calibration closed");
    this.#probes++;
    if (
      comparable &&
      [originalMs, componentMs].every((n) => Number.isFinite(n) && n >= 1 && n <= 30000)
    ) {
      this.#samples.push({ original: originalMs, component: componentMs });
    }
    if (this.#samples.length >= 3) {
      // Require a material advantage in every matched observation. Preserve
      // the existing component route on noise, a tie or mixed observations.
      if (this.#samples.every((s) => s.original <= s.component * 0.9)) {
        this.#next = "original";
        this.#state = "selected";
      } else if (this.#samples.every((s) => s.component <= s.original * 0.9)) {
        this.#state = "selected";
      } else this.#state = "inconclusive";
    } else if (this.#probes >= 4) this.#state = "inconclusive";
    return this.selection;
  }
}

/** Full ordered receipt and state parity, not a digest-only comparison. */
export function assertKernelParity(a: ResidentResult[], b: ResidentResult[]) {
  if (a.length !== b.length) throw Error("Kernel prediction parity");
  for (let i = 0; i < a.length; i++) {
    const x = a[i],
      y = b[i];
    if (x.completed !== y.completed || x.trace.length !== y.trace.length)
      throw Error("Kernel prediction parity");
    for (let j = 0; j < x.trace.length; j++) {
      const left = x.trace[j],
        right = y.trace[j];
      if (
        JSON.stringify(left.receipt) !== JSON.stringify(right.receipt) ||
        !equalStateBytes(left.bytes, right.bytes)
      )
        throw Error("Kernel prediction parity");
    }
  }
}
export function comparableKernelWork(a: ResidentWork, b: ResidentWork) {
  return (
    a.ticks > 0 &&
    a.ticks === b.ticks &&
    a.commands === b.commands &&
    a.restores === b.restores &&
    a.reusedTicks === b.reusedTicks &&
    a.reusedCommands === b.reusedCommands &&
    a.cacheHits === b.cacheHits &&
    a.stateJoins === b.stateJoins &&
    a.rootReused === b.rootReused &&
    a.reset === b.reset
  );
}
