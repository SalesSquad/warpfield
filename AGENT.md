# Warpfield agent protocol

`warpfield.agent.v1`. Humans fly with the pointer. Agents fly by command on `/`.

Do not loop `clearance` or `log`. Each one calls Grok and spends the app owner's quota. Steer, pose, and chart are free.

## Call

On the flight page:

```js
await window.warpfield.execute({ op: "steer", x: 1, y: 0, seconds: 6 })
```

From a parent frame on the same origin or grok.com:

```js
iframe.contentWindow.postMessage(
  { type: "warpfield.agent", id: "1", command: { op: "pose" } },
  targetOrigin,
)
```

The reply is `{ type: "warpfield.agent.result", id, result }`.

Machine-readable index: `/agent.json`.

## Commands

| op | fields | effect |
| --- | --- | --- |
| `pose` | | heading, pitch, warp, cruise, boost, mute, mood |
| `steer` | `x`, `y`, `seconds` | nose the ship. Positive x turns right. Positive y pitches up. Yields when a person steers. |
| `release` | | hand the stick back |
| `cruise` | `value` 0..1 | set speed |
| `boost` | `on` | latch boost |
| `mute` | `on` | mute the hum and spoken lines |
| `chart` | | places actually visited, mood course, last samples, saved log |
| `clear-chart` | | forget the trace |
| `clearance` | `wish` optional | Grok names one sector, speaks it, drops it on the chart |
| `log` | | Grok writes one paragraph from the trace only, then Eve reads it |

A clearance only names a place the pilot asked for. A log may name only sectors already on the chart. Do not invent places in follow-up commands.

## Signs

The camera looks down −Z. Stars live at negative Z and move toward the camera. Positive yaw swings stars to screen-left. Positive pitch swings them down.
