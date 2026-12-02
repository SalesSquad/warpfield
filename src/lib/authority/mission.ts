import { FlightAuthority, type AuthorityPose } from "./runtime.ts";
import type { PreviewSpec, PreviewTicket, ExactMissionReceipt, RawLeg } from "./preview-types.ts";

type Running = {
  ticket: PreviewTicket;
  executed: number;
  leg: number;
  within: number;
  resolve: (r: ExactMissionReceipt) => void;
};
export class MissionController {
  private readonly authority: FlightAuthority;
  private pending: PreviewTicket | null = null;
  private running: Running | null = null;
  private serial = 0;
  paused = false;
  constructor(authority: FlightAuthority) {
    this.authority = authority;
  }
  pause(on: boolean) {
    if (on) this.interrupt("Preview opened");
    else {
      this.pending = null;
      this.authority.cancelProgram();
    }
    this.paused = on;
  }
  preview(spec: PreviewSpec): PreviewTicket {
    if (!this.paused || this.running) throw Error("Pause flight before previewing");
    this.pending = null;
    this.pending = this.authority.preview("plan-" + ++this.serial, spec);
    return structuredClone(this.pending);
  }
  currentLeg(): RawLeg | null {
    const r = this.running;
    return r?.ticket.spec.kind === "controls" ? r.ticket.spec.legs[r.leg] : null;
  }
  commit(id: string): Promise<ExactMissionReceipt> {
    const ticket = this.pending;
    if (
      !this.paused ||
      !ticket ||
      ticket.id !== id ||
      this.authority.pose().digest !== ticket.start.digest
    )
      throw Error("Preview is stale; generate it again");
    if (ticket.spec.kind === "program") this.authority.commitProgram(ticket);
    this.pending = null;
    this.paused = false;
    return new Promise((resolve) => {
      this.running = { ticket, executed: 0, leg: 0, within: 0, resolve };
      if (ticket.ticks === 0) this.finish("completed");
    });
  }
  advance(): AuthorityPose | null {
    const r = this.running;
    if (!r) return null;
    const spec = r.ticket.spec;
    let pose: AuthorityPose;
    if (spec.kind === "program") {
      try {
        pose = this.authority.stepProgram();
      } catch (err) {
        this.finish("diverged", err instanceof Error ? err.message : "Program rejected");
        return this.authority.pose();
      }
    } else if (spec.kind === "goal")
      pose = this.authority.stepGoal(spec.target, r.ticket.goal!.index);
    else {
      const leg = spec.legs[r.leg];
      pose = this.authority.stepRaw(leg);
      r.within++;
      if (r.within === leg.ticks) {
        r.leg++;
        r.within = 0;
      }
    }
    r.executed++;
    if (r.executed === r.ticket.ticks)
      this.finish(pose.digest === r.ticket.endDigest ? "completed" : "diverged");
    return pose;
  }
  interrupt(reason: string) {
    this.pending = null;
    if (this.running) this.finish("interrupted", reason);
    this.authority.cancelProgram();
  }
  private finish(status: ExactMissionReceipt["status"], reason?: string) {
    const r = this.running;
    if (!r) return;
    const actualDigest = this.authority.pose().digest;
    this.running = null;
    this.authority.cancelProgram();
    r.resolve({
      status: status === "completed" && actualDigest !== r.ticket.endDigest ? "diverged" : status,
      id: r.ticket.id,
      startDigest: r.ticket.start.digest,
      expectedDigest: r.ticket.endDigest,
      actualDigest,
      ticks: r.executed,
      reason,
    });
  }
}
