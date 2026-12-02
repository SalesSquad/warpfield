# ADR 0002: Agent execution receipts, bounded spend and arrival semantics

Status: implemented candidate on `warpfield/deterministic-core`

Date: 1 December 2026

## Context

`warpfield.agent.v1` exposed the live browser ship directly. It made agents and humans share the same flight engine, but a successful `steer` response only proved that an autopilot target had been scheduled. It did not say whether the motion completed, a human interrupted it, a newer command superseded it, or the renderer stopped. Repeated paid commands also had no request-level idempotency receipt, and a Grok clearance was written to the chart before the associated motion completed.

The independently verified Rust authority in `crates/warp-core` remains deliberately separate from the current Three.js renderer. This decision therefore improves the browser execution contract without claiming Rust-authoritative universe state.

## Decision

Warpfield adds `warpfield.agent.v2` while retaining v1 compatibility.

### Readiness

`window.warpfield.ready()` is the explicit runtime gate. The API object may exist before the dynamically imported WebGL engine has started; callers must not infer readiness from API visibility alone.

### Idempotent envelopes

Every v2 command uses:

```json
{
  "protocol": "warpfield.agent.v2",
  "requestId": "caller-selected-id",
  "command": { "op": "pose" }
}
```

The browser gateway keys its in-memory ledger by caller origin and request ID. Repeating the same command returns the original receipt with `replayed: true` and zero additional charge. Reusing an ID for different input fails closed. The current receipt ledger is bounded to 256 entries and five minutes.

### Motion lifecycle

Autopilot commands return one of six states:

- `scheduled`
- `completed`
- `interrupted`
- `released`
- `superseded`
- `disposed`

`wait: true` resolves after a terminal state. Human pointer or keyboard input interrupts the motion. A newer agent motion supersedes the older one. Overlay pause, explicit release, page hiding and engine disposal resolve the pending handle rather than leaving its promise open.

### Arrival and chart truth

A clearance response names a proposed sector and schedules an eight-second motion. The sector is added to the flight chart only after that exact motion reports `completed`. Interrupted, released, superseded and disposed motions do not create a visited place.

### Spend controls

Free flight and read operations do not consume model budget. `clearance` and `log` each reserve one generation unit; `speak: true` reserves one additional speech unit.

The browser gateway allows four spend units per caller origin in a rolling 60-second window. The server independently caps the current process at eight spend units per rolling minute. Identical server requests are memoized for five minutes, including in-flight requests. Generation and speech calls use 15-second and 12-second timeouts respectively.

These controls are bounded abuse and retry protections. They are not a durable distributed billing ledger, identity system or cross-instance quota.

### Compatibility

`window.warpfield.execute(command)` and the `warpfield.agent` postMessage contract remain available as v1. Legacy clearance and log calls preserve spoken output by default. New integrations use `executeV2`, strict parsing and explicit speech selection.

## Consequences

- Agent callers can distinguish accepted scheduling from final motion outcome.
- Duplicate retries do not execute or spend twice within the bounded receipt window.
- The chart no longer treats a model response as proof of arrival.
- Provider absence fails closed and leaves the chart unchanged.
- The browser still owns presentation flight state. V2 receipts prove browser command execution, not Rust-authoritative world transitions.
- A future WASM/native adapter must replace the browser pose source with accepted `warp-core` receipts without changing the v2 envelope semantics.

## Rejected alternatives

1. Treat scheduling as completion. Rejected because it produced false arrival claims and unresolved human-interruption races.
2. Remove v1 immediately. Rejected because existing Grok/embedder integrations need a migration window.
3. Put quota enforcement only in the browser. Rejected because direct server calls would bypass it; a process-local server cap is retained as a second boundary.
4. Claim the Rust core is already authoritative for the browser. Rejected because no WASM or native bridge has yet been verified end to end.
5. Store receipts indefinitely in local storage. Rejected because the current contract is session execution idempotency, not durable identity or accounting.
