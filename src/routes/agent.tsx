import { createFileRoute, Link } from "@tanstack/react-router";
import { PROTOCOL_V2 } from "@/agent/protocol";

export const Route = createFileRoute("/agent")({
  component: AgentPage,
});

function AgentPage() {
  return (
    <main className="agent-page">
      <p className="brand">Warpfield</p>
      <h1>Agent protocol</h1>
      <p className="agent-lead">
        {PROTOCOL_V2}. The live ship is on the flight page. V2 wraps every command in a unique
        request and returns a bounded, idempotent execution receipt.
      </p>
      <pre className="agent-result">{`await window.warpfield.executeV2({
  protocol: "warpfield.agent.v2",
  requestId: crypto.randomUUID(),
  command: { op: "steer", x: 1, y: 0, seconds: 6, wait: true }
})`}</pre>
      <ul className="agent-ops">
        <li>
          <span>receipt</span> duplicate request IDs replay the original result without executing
          twice
        </li>
        <li>
          <span>steer</span> wait for completed, interrupted, released or superseded motion
        </li>
        <li>
          <span>chart</span> a cleared sector appears only after its autopilot motion completes
        </li>
        <li>
          <span>clearance</span> and <span>log</span> use one generation unit; speech adds one unit
        </li>
      </ul>
      <p>
        <Link to="/" className="text-btn">
          Back to the field
        </Link>
      </p>
    </main>
  );
}
