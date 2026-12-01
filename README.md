# Warpfield

A warp-speed starfield you steer with the pointer. Hold to boost. Ask Grok for a sector and the ship noses that way until you take the stick back.

The flight writes a chart: the path you flew, the sectors you were actually cleared into, and one spoken log from that trace. It stays in the browser.

Agents fly the same ship. Protocol `warpfield.agent.v1` is in [AGENT.md](AGENT.md) and `/agent.json`. On the flight page, `window.warpfield.execute({ op })`.

Speed, density, and mute are saved too.