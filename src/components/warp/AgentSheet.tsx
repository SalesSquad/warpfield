import { useState, type FormEvent } from "react";
import { PROTOCOL_V2, type AgentReceipt } from "@/agent/protocol";

const EXAMPLE = `{ "op": "steer", "x": 0.6, "y": 0.2, "seconds": 6, "wait": false }`;

type Props = {
  onClose: () => void;
  onRun: (command: string) => Promise<AgentReceipt>;
};

export function AgentSheet({ onClose, onRun }: Props) {
  const [command, setCommand] = useState(EXAMPLE);
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const next = await onRun(command);
      setResult(JSON.stringify(next, null, 2));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="chart-layer" data-ui role="presentation" onClick={onClose}>
      <section
        className="chart-panel agent-panel"
        role="dialog"
        aria-label="Agent protocol"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="chart-head">
          <div>
            <h2>Agent</h2>
            <p>{PROTOCOL_V2}</p>
          </div>
          <button type="button" className="text-btn" onClick={onClose}>
            Close
          </button>
        </header>
        <p className="chart-empty">
          V2 returns an idempotent execution receipt. A steering receipt says whether the motion was
          scheduled, completed, interrupted, released or superseded. Clearance and log use one
          generation unit; set <span className="mono">speak: true</span> to spend one additional
          speech unit.
        </p>
        <form className="agent-form" onSubmit={submit}>
          <label className="ctrl">
            <span className="ctrl-label">Command</span>
            <textarea
              className="agent-command"
              value={command}
              spellCheck={false}
              rows={4}
              onChange={(event) => setCommand(event.target.value)}
            />
          </label>
          <button type="submit" className="log-btn" disabled={busy}>
            {busy ? "Running" : "Run with receipt"}
          </button>
        </form>
        {result ? <pre className="agent-result">{result}</pre> : null}
      </section>
    </div>
  );
}
