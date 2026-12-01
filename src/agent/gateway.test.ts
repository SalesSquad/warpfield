import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AgentGateway } from "./gateway.ts";
import {
  PROTOCOL,
  PROTOCOL_V2,
  parseCommand,
  parseEnvelope,
  type AgentResult,
} from "./protocol.ts";

function envelope(requestId: string, command: Record<string, unknown>) {
  return { protocol: PROTOCOL_V2, requestId, command };
}

const ok = (): AgentResult => ({ ok: true, protocol: PROTOCOL });

describe("agent v2 envelope", () => {
  it("rejects malformed or coercive commands", () => {
    assert.deepEqual(parseEnvelope({}), { error: `protocol must be ${PROTOCOL_V2}.` });
    assert.deepEqual(parseEnvelope(envelope("bad id", { op: "pose" })), {
      error: "requestId must be 1 to 80 URL-safe characters.",
    });
    assert.deepEqual(parseEnvelope(envelope("r1", { op: "steer", x: "1", y: 0 })), {
      error: "x must be a number.",
    });
  });

  it("defaults v2 speech and waiting to off", () => {
    assert.deepEqual(parseEnvelope(envelope("r2", { op: "clearance", wish: " quiet   place " })), {
      protocol: PROTOCOL_V2,
      requestId: "r2",
      command: { op: "clearance", wish: "quiet place", speak: false },
    });
    assert.deepEqual(parseEnvelope(envelope("r3", { op: "steer", x: 1, y: 0 })), {
      protocol: PROTOCOL_V2,
      requestId: "r3",
      command: { op: "steer", x: 1, y: 0, seconds: 8, wait: false },
    });
  });

  it("preserves spoken defaults for the legacy parser", () => {
    assert.deepEqual(parseCommand({ op: "log" }, { defaultSpeak: true }), {
      op: "log",
      speak: true,
    });
    assert.deepEqual(parseCommand({ op: "clearance", wish: "north" }, { defaultSpeak: true }), {
      op: "clearance",
      wish: "north",
      speak: true,
    });
  });
});

describe("AgentGateway", () => {
  it("deduplicates concurrent and later retries", async () => {
    let calls = 0;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gateway = new AgentGateway(async () => {
      calls += 1;
      await blocked;
      return ok();
    });
    const request = envelope("same-request", { op: "pose" });
    const first = gateway.run(request, "https://grok.com");
    const second = gateway.run(request, "https://grok.com");
    assert.equal(calls, 1);
    release();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.replayed, false);
    assert.equal(b.replayed, true);
    assert.equal(b.budget.charged, 0);
    const third = await gateway.run(request, "https://grok.com");
    assert.equal(third.replayed, true);
    assert.equal(third.budget.charged, 0);
    assert.equal(calls, 1);
  });

  it("fails closed when a request id is reused for different input", async () => {
    let calls = 0;
    const gateway = new AgentGateway(async () => {
      calls += 1;
      return ok();
    });
    await gateway.run(envelope("fixed", { op: "pose" }), "direct");
    const conflict = await gateway.run(envelope("fixed", { op: "chart" }), "direct");
    assert.equal(conflict.status, "rejected");
    assert.match(conflict.result.error ?? "", /different command/);
    assert.equal(calls, 1);
  });

  it("local navigation and speech never consume model budget", async () => {
    const gateway = new AgentGateway(async () => ok(), { maxSpendUnits: 0 });
    for (let i=0;i<10;i++) {
      const receipt = await gateway.run(envelope("local-"+i,{op:"clearance",speak:true}));
      assert.equal(receipt.status,"completed");
      assert.equal(receipt.budget.charged,0);
    }
  });

  it("does not charge free flight commands", async () => {
    const gateway = new AgentGateway(async () => ok(), { maxSpendUnits: 0 });
    const receipt = await gateway.run(
      envelope("steer-free", { op: "steer", x: 0.5, y: -0.5, seconds: 2 }),
      "direct",
    );
    assert.equal(receipt.status, "completed");
    assert.deepEqual(receipt.budget, {
      charged: 0,
      used: 0,
      limit: 0,
      windowMs: 60_000,
      resetsAt: null,
    });
  });
});
