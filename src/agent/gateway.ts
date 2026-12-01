import {
  PROTOCOL,
  PROTOCOL_V2,
  parseEnvelope,
  type AgentBudgetReceipt,
  type AgentCommand,
  type AgentEnvelope,
  type AgentReceipt,
  type AgentResult,
} from "./protocol.ts";

export type AgentExecutionContext = {
  requestId: string;
  origin: string;
};

type ExecuteCommand = (
  command: AgentCommand,
  context: AgentExecutionContext,
) => Promise<AgentResult>;

type GatewayOptions = {
  now?: () => number;
  maxSpendUnits?: number;
  spendWindowMs?: number;
  ledgerTtlMs?: number;
  maxLedgerEntries?: number;
};

type LedgerEntry = {
  fingerprint: string;
  expiresAt: number;
  promise: Promise<AgentReceipt>;
};

type SpendEvent = { at: number; units: number };

const DEFAULT_SPEND_UNITS = 4;
const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_LEDGER_TTL_MS = 5 * 60_000;
const DEFAULT_LEDGER_ENTRIES = 256;

function spendUnits(command: AgentCommand): number {
  if (command.op !== "clearance" && command.op !== "log") return 0;
  return 1 + (command.speak ? 1 : 0);
}

function safeOrigin(origin: string): string {
  const trimmed = origin.trim();
  return trimmed ? trimmed.slice(0, 240) : "direct";
}

function iso(timestamp: number): string {
  return new Date(Math.max(0, timestamp)).toISOString();
}

export class AgentGateway {
  private readonly now: () => number;
  private readonly maxSpendUnits: number;
  private readonly spendWindowMs: number;
  private readonly ledgerTtlMs: number;
  private readonly maxLedgerEntries: number;
  private readonly executeCommand: ExecuteCommand;
  private readonly ledger = new Map<string, LedgerEntry>();
  private readonly spend = new Map<string, SpendEvent[]>();

  constructor(executeCommand: ExecuteCommand, options: GatewayOptions = {}) {
    this.executeCommand = executeCommand;
    this.now = options.now ?? Date.now;
    this.maxSpendUnits = Math.max(0, Math.floor(options.maxSpendUnits ?? DEFAULT_SPEND_UNITS));
    this.spendWindowMs = Math.max(1, Math.floor(options.spendWindowMs ?? DEFAULT_WINDOW_MS));
    this.ledgerTtlMs = Math.max(1, Math.floor(options.ledgerTtlMs ?? DEFAULT_LEDGER_TTL_MS));
    this.maxLedgerEntries = Math.max(
      1,
      Math.floor(options.maxLedgerEntries ?? DEFAULT_LEDGER_ENTRIES),
    );
  }

  async run(input: unknown, origin = "direct"): Promise<AgentReceipt> {
    const parsed = parseEnvelope(input);
    const normalizedOrigin = safeOrigin(origin);
    if ("error" in parsed) {
      return this.rejection("invalid", normalizedOrigin, parsed.error, undefined, 0);
    }
    return this.execute(parsed, normalizedOrigin);
  }

  private async execute(envelope: AgentEnvelope, origin: string): Promise<AgentReceipt> {
    const now = this.now();
    this.prune(now);
    const key = `${origin}\n${envelope.requestId}`;
    const fingerprint = JSON.stringify(envelope.command);
    const existing = this.ledger.get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        return this.rejection(
          envelope.requestId,
          origin,
          "requestId was already used for a different command.",
          envelope.command,
          0,
        );
      }
      const receipt = await existing.promise;
      return {
        ...receipt,
        replayed: true,
        budget: { ...receipt.budget, charged: 0 },
      };
    }

    if (this.ledger.size >= this.maxLedgerEntries) {
      return this.rejection(
        envelope.requestId,
        origin,
        "The idempotency ledger is full. Retry after an earlier receipt expires.",
        envelope.command,
        0,
      );
    }

    const units = spendUnits(envelope.command);
    const budget = this.reserve(origin, units, now);
    if (!budget) {
      return this.rejection(
        envelope.requestId,
        origin,
        "Agent spend budget exceeded for this origin.",
        envelope.command,
        0,
      );
    }

    const acceptedAt = iso(now);
    const promise = (async (): Promise<AgentReceipt> => {
      let result: AgentResult;
      try {
        result = await this.executeCommand(envelope.command, {
          requestId: envelope.requestId,
          origin,
        });
      } catch (error) {
        result = {
          ok: false,
          protocol: PROTOCOL,
          error: error instanceof Error ? error.message : "Agent execution failed.",
        };
      }
      return {
        protocol: PROTOCOL_V2,
        requestId: envelope.requestId,
        origin,
        status: result.ok ? "completed" : "rejected",
        replayed: false,
        acceptedAt,
        completedAt: iso(this.now()),
        command: envelope.command,
        result,
        budget: this.budgetReceipt(origin, units, this.now()),
      };
    })();

    this.ledger.set(key, {
      fingerprint,
      expiresAt: now + this.ledgerTtlMs,
      promise,
    });
    return promise;
  }

  private reserve(origin: string, units: number, now: number): AgentBudgetReceipt | null {
    const events = this.activeSpend(origin, now);
    const used = events.reduce((total, event) => total + event.units, 0);
    if (used + units > this.maxSpendUnits) return null;
    if (units > 0) events.push({ at: now, units });
    this.spend.set(origin, events);
    return this.budgetReceipt(origin, units, now);
  }

  private activeSpend(origin: string, now: number): SpendEvent[] {
    const cutoff = now - this.spendWindowMs;
    const events = (this.spend.get(origin) ?? []).filter((event) => event.at > cutoff);
    if (events.length === 0) this.spend.delete(origin);
    else this.spend.set(origin, events);
    return events;
  }

  private budgetReceipt(origin: string, charged: number, now: number): AgentBudgetReceipt {
    const events = this.activeSpend(origin, now);
    const used = events.reduce((total, event) => total + event.units, 0);
    const first = events[0];
    return {
      charged,
      used,
      limit: this.maxSpendUnits,
      windowMs: this.spendWindowMs,
      resetsAt: first ? iso(first.at + this.spendWindowMs) : null,
    };
  }

  private rejection(
    requestId: string,
    origin: string,
    error: string,
    command: AgentCommand | undefined,
    charged: number,
  ): AgentReceipt {
    const now = this.now();
    return {
      protocol: PROTOCOL_V2,
      requestId,
      origin,
      status: "rejected",
      replayed: false,
      acceptedAt: iso(now),
      completedAt: iso(now),
      ...(command ? { command } : {}),
      result: { ok: false, protocol: PROTOCOL, error },
      budget: this.budgetReceipt(origin, charged, now),
    };
  }

  private prune(now: number): void {
    for (const [key, entry] of this.ledger) {
      if (entry.expiresAt <= now) this.ledger.delete(key);
    }
    for (const origin of this.spend.keys()) this.activeSpend(origin, now);
  }
}
