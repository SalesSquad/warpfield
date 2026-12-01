import type { AuthorityPose, MotionAuthority } from "../../lib/authority/runtime.ts";
export type AutopilotStatus =
  "scheduled" | "completed" | "interrupted" | "released" | "superseded" | "disposed";

export type AutopilotReceipt = {
  id: string;
  status: AutopilotStatus;
  x: number;
  y: number;
  durationSeconds: number;
  startedAtSeconds: number;
  endedAtSeconds: number | null;
  reason?: string;
  authority?: MotionAuthority;
};

export type AutopilotSample = {
  id: string;
  x: number;
  y: number;
};

export type AutopilotHandle = {
  id: string;
  receipt: AutopilotReceipt;
  done: Promise<AutopilotReceipt>;
};

type ActiveMotion = {
  receipt: AutopilotReceipt;
  endsAtSeconds: number;
  endTick?: number;
  resolve: (receipt: AutopilotReceipt) => void;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

export class AutopilotController {
  private active: ActiveMotion | null = null;
  private readonly history = new Map<string, AutopilotReceipt>();
  private readonly historyCapacity: number;
  private sequence = 0;

  private readonly authorityPose?: () => AuthorityPose;
  constructor(historyCapacity = 64, authorityPose?: () => AuthorityPose) {
    this.historyCapacity = historyCapacity;
    this.authorityPose = authorityPose;
  }

  schedule(x: number, y: number, seconds: number, nowSeconds: number): AutopilotHandle {
    const now = Math.max(0, finite(nowSeconds, 0));
    const duration = clamp(finite(seconds, 0.2), 0.2, 30);
    this.finishActive("superseded", now, "A newer motion command replaced it.");

    const id = `motion-${++this.sequence}`;
    const authority = this.authorityPose?.();
    const receipt: AutopilotReceipt = {
      id,
      status: "scheduled",
      x: clamp(finite(x, 0), -1, 1),
      y: clamp(finite(y, 0), -1, 1),
      durationSeconds: duration,
      startedAtSeconds: now,
      endedAtSeconds: null,
      ...(authority
        ? { authority: { startTick: authority.tick, startDigest: authority.digest } }
        : {}),
    };
    let resolve!: (receipt: AutopilotReceipt) => void;
    const done = new Promise<AutopilotReceipt>((next) => {
      resolve = next;
    });
    this.active = {
      receipt,
      endsAtSeconds: now + duration,
      ...(authority ? { endTick: authority.tick + Math.ceil(duration * 60) } : {}),
      resolve,
    };
    return { id, receipt: structuredClone(receipt), done };
  }

  sample(nowSeconds: number): AutopilotSample | null {
    const active = this.active;
    if (!active) return null;
    const now = Math.max(active.receipt.startedAtSeconds, finite(nowSeconds, 0));
    const tick = this.authorityPose?.().tick;
    if (
      active.endTick !== undefined && tick !== undefined
        ? tick >= active.endTick
        : now >= active.endsAtSeconds
    ) {
      this.finishActive("completed", now);
      return null;
    }
    return {
      id: active.receipt.id,
      x: active.receipt.x,
      y: active.receipt.y,
    };
  }

  interrupt(nowSeconds: number, reason = "The pilot took the controls."): AutopilotReceipt | null {
    return this.finishActive("interrupted", nowSeconds, reason);
  }

  release(nowSeconds: number, reason = "Control was released."): AutopilotReceipt | null {
    return this.finishActive("released", nowSeconds, reason);
  }

  dispose(nowSeconds: number): AutopilotReceipt | null {
    return this.finishActive("disposed", nowSeconds, "The flight engine stopped.");
  }

  current(): AutopilotReceipt | null {
    return this.active ? structuredClone(this.active.receipt) : null;
  }

  receipt(id: string): AutopilotReceipt | null {
    if (this.active?.receipt.id === id) return structuredClone(this.active.receipt);
    const receipt = this.history.get(id);
    return receipt ? structuredClone(receipt) : null;
  }

  private finishActive(
    status: Exclude<AutopilotStatus, "scheduled">,
    nowSeconds: number,
    reason?: string,
  ): AutopilotReceipt | null {
    const active = this.active;
    if (!active) return null;
    const end = this.authorityPose?.();
    const finalReceipt: AutopilotReceipt = {
      ...active.receipt,
      status,
      endedAtSeconds: Math.max(
        active.receipt.startedAtSeconds,
        finite(nowSeconds, active.receipt.startedAtSeconds),
      ),
      ...(reason ? { reason } : {}),
      ...(active.receipt.authority && end
        ? {
            authority: {
              ...active.receipt.authority,
              endTick: end.tick,
              endDigest: end.digest,
              endPosition: [...end.position],
            },
          }
        : {}),
    };
    this.active = null;
    this.remember(finalReceipt);
    active.resolve(structuredClone(finalReceipt));
    return structuredClone(finalReceipt);
  }

  private remember(receipt: AutopilotReceipt): void {
    if (this.historyCapacity <= 0) return;
    this.history.set(receipt.id, structuredClone(receipt));
    while (this.history.size > this.historyCapacity) {
      const oldest = this.history.keys().next().value as string | undefined;
      if (!oldest) break;
      this.history.delete(oldest);
    }
  }
}
