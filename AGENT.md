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

All flight operations run locally with zero model charges. Speech uses an available local device voice, otherwise text only.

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
| `clearance`   | `wish` optional, `speak` optional    | Local navigation names a sector and schedules an eight-second motion. The sector is recorded only if that motion completes.    |
| `log`         | `speak` optional                     | Local navigation writes one paragraph from the recorded trace only                                                             |

A clearance response is not proof of arrival. `motion.status` is the receipt. Only `completed` clearance motion
adds the sector to the chart; `interrupted`, `released`, `superseded` and `disposed` do not.

## Legacy call

```js
await window.warpfield.execute({ op: "steer", x: 1, y: 0, seconds: 6 });
```

Legacy calls preserve spoken `clearance` and `log` defaults but do not provide request-level idempotency or a spend
receipt. New integrations should use v2.

## Authority boundary

The browser loads the compiled Rust `warp-wasm` adapter before declaring readiness. Accepted 60 Hz ticks from `warp-core` own integer world position, velocity and attitude. Three.js consumes the corresponding displacement and rotation; the chart projects accepted world positions. Agent pose includes `authority`; terminal steering receipts include start/end tick, digest and end position. Invalid or unavailable authority fails closed, without a second JavaScript physics state.

The Rust digest is a deterministic divergence diagnostic, not authentication. Single-ship session authority is in-memory; this does not implement persistent multiplayer, trusted remote clients, or actual 3D sector geography. The chart remains locally persisted and fictional sector names label completed motions.

## Signs

The camera looks down −Z. Stars live at negative Z and move toward the camera. Positive yaw swings stars to
screen-left. Positive pitch swings them down.

## Neural execution evidence

Clearance and log expose `result.modelEvidence`. The primary model is Warpfield Neural v2 with browser CPU inference; explicit-intent guard decisions or execution failures are marked deterministic fallback. Names and text are grammar constrained; logs copy only recorded chart facts. The model is not a verified general-purpose natural-language controller.
