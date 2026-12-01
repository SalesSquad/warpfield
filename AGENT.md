# Warpfield agent protocol

Primary contract: `warpfield.agent.v2`. Legacy `warpfield.agent.v1` remains available for existing callers.
Humans and agents operate the same live ship on `/`; pointer or keyboard input always takes control from an agent.

Machine-readable index: `/agent.json`.

## Receipt call

Wait for the renderer before sending flight commands:

```js
while (!window.warpfield?.ready()) await new Promise((resolve) => setTimeout(resolve, 50));
```

Then submit a receipt request:

```js
const receipt = await window.warpfield.executeV2({
  protocol: "warpfield.agent.v2",
  requestId: crypto.randomUUID(),
  command: { op: "steer", x: 1, y: 0, seconds: 6, wait: true },
});
```

A request ID is scoped to its caller origin for five minutes in the current browser session. Repeating the same ID
and command returns the original receipt with `replayed: true`. Reusing the ID for different input fails closed.
This is execution idempotency and spend control, not user authentication.

From an allowed parent frame:

```js
iframe.contentWindow.postMessage(
  {
    type: "warpfield.agent.v2",
    envelope: {
      protocol: "warpfield.agent.v2",
      requestId: crypto.randomUUID(),
      command: { op: "pose" },
    },
  },
  targetOrigin,
);
```

The reply is `{ type: "warpfield.agent.v2.result", receipt }`.

## Budget

Free operations do not consume model budget. `clearance` and `log` each reserve one generation unit. Setting
`speak: true` reserves one additional speech unit. The browser gateway currently allows four spend units per
caller origin in a rolling 60-second window. Duplicate receipts do not spend again. The server independently caps
the current process at eight spend units per rolling minute. Server-side request IDs also memoize identical
in-flight and completed model requests for five minutes within that process. These are bounded fallbacks, not a
durable distributed billing ledger.

## Commands

| op            | fields                               | effect                                                                                                             |
| ------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `pose`        |                                      | heading, pitch, warp, cruise, boost, mute and mood                                                                 |
| `steer`       | `x`, `y`, `seconds`, `wait` optional | positive x turns right; positive y pitches up. `wait: true` resolves after the motion completes or is interrupted. |
| `release`     |                                      | release the active agent motion                                                                                    |
| `cruise`      | `value` 0..1                         | set cruise speed                                                                                                   |
| `boost`       | `on`                                 | latch boost                                                                                                        |
| `mute`        | `on`                                 | mute the hum and spoken lines                                                                                      |
| `chart`       |                                      | sectors actually reached, mood course, recent samples and saved log                                                |
| `clear-chart` |                                      | forget the local trace                                                                                             |
| `clearance`   | `wish` optional, `speak` optional    | Grok names a sector and schedules an eight-second motion. The sector is recorded only if that motion completes.    |
| `log`         | `speak` optional                     | Grok writes one paragraph from the recorded trace only                                                             |

A clearance response is not proof of arrival. `motion.status` is the receipt. Only `completed` clearance motion
adds the sector to the chart; `interrupted`, `released`, `superseded` and `disposed` do not.

## Legacy call

```js
await window.warpfield.execute({ op: "steer", x: 1, y: 0, seconds: 6 });
```

Legacy calls preserve spoken `clearance` and `log` defaults but do not provide request-level idempotency or a spend
receipt. New integrations should use v2.

## Authority boundary

The current browser renderer still owns the live visual flight state. The source-pinned Rust authority in
`crates/warp-core` is independently verified but is not yet connected through WASM or a native bridge. V2 receipts
therefore prove browser command execution and motion outcome, not Rust-authoritative universe state.

## Signs

The camera looks down −Z. Stars live at negative Z and move toward the camera. Positive yaw swings stars to
screen-left. Positive pitch swings them down.
