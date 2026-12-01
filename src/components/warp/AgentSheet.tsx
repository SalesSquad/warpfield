import { useState, type FormEvent } from "react";
import { PROTOCOL, type AgentResult } from "@/agent/protocol";

const EXAMPLE = `{ "op": "steer", "x": 0.6, "y": 0.2, "seconds": 6 }`;

type Props = {
  onClose: () => void;
  onRun: (command: string) => Promise<AgentResult>;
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
            <p>{PROTOCOL}</p>
          </div>
          <button type="button" className="text-btn" onClick={onClose}>
            Close
          </button>
        </header>
        <p className="chart-empty">
          Call <span className="mono">window.warpfield.execute</span> on this page, or post a message of type{" "}
          <span className="mono">warpfield.agent</span>. Positive x turns right. Positive y pitches up. Clearance
          and log call Grok once each.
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
            {busy ? "Running" : "Run"}
          </button>
        </form>
        {result ? <pre className="agent-result">{result}</pre> : null}
      </section>
    </div>
  );
}
