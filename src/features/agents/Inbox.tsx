import { useState, type FormEvent } from "react";
import { api, type AgentsState } from "../../ipc";

type Props = { workspaceId: string; state: AgentsState; act: (action: () => Promise<unknown>) => Promise<boolean> };

/** Approval requests and the Relay. */
export default function Inbox({ workspaceId, state, act }: Props) {
  const [recipient, setRecipient] = useState("all");
  const [body, setBody] = useState("");

  const send = (e: FormEvent) => {
    e.preventDefault();
    void act(() => api.relayPost(workspaceId, recipient, body)).then((ok) => ok && setBody(""));
  };

  return (
    <div className="page">
      <h2>Approvals</h2>
      {state.approvals.length === 0 && <p className="hint">Nothing has asked for approval.</p>}
      {state.approvals.map((a) => (
        <div key={a.id} className="approval">
          <div>
            <strong>{a.requester}</strong> wants to <code>{a.action}</code>
            <div className="hint">{a.detail}</div>
          </div>
          {a.status === "pending" ? (
            <span className="actions">
              <button className="primary" onClick={() => void act(() => api.decide(a.id, true))}>
                Approve
              </button>
              <button onClick={() => void act(() => api.decide(a.id, false))}>Reject</button>
            </span>
          ) : (
            <span className={a.status === "rejected" ? "hint" : "ok"}>{a.status}</span>
          )}
        </div>
      ))}

      <h2>Relay</h2>
      {state.messages.length === 0 && <p className="hint">No messages yet.</p>}
      {state.messages.map((m) => (
        <p key={m.id} className="relay-line">
          <span className="hint">{new Date(m.at).toLocaleTimeString()}</span> <strong>{m.sender}</strong> → {m.recipient}:{" "}
          {m.body}
        </p>
      ))}
      <form className="agent-form" onSubmit={send}>
        <label>
          To
          <select value={recipient} onChange={(e) => setRecipient(e.target.value)}>
            <option value="all">Everyone</option>
            {state.bays.map((b) => (
              <option key={b.id}>{b.name}</option>
            ))}
          </select>
        </label>
        <label className="wide">
          Message
          <input value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
        <button disabled={!body.trim()}>Send</button>
      </form>
    </div>
  );
}
