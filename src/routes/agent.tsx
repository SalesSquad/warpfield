import { createFileRoute, Link } from "@tanstack/react-router";
import { PROTOCOL } from "@/agent/protocol";

export const Route = createFileRoute("/agent")({
  component: AgentPage,
});

function AgentPage() {
  return (
    <main className="agent-page">
      <p className="brand">Warpfield</p>
      <h1>Agent protocol</h1>
      <p className="agent-lead">
        {PROTOCOL}. The ship lives on the flight page. Commands sent here do not fly it.
      </p>
      <pre className="agent-result">{`await window.warpfield.execute({ op: "steer", x: 1, y: 0, seconds: 6 })`}</pre>
      <ul className="agent-ops">
        <li>
          <span>pose</span> heading, pitch, warp, mood
        </li>
        <li>
          <span>steer</span> x right, y up, then release when a person takes the stick
        </li>
        <li>
          <span>chart</span> only sectors that were actually cleared
        </li>
        <li>
          <span>clearance</span> and <span>log</span> call Grok once. Do not loop them.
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
