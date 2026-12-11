import { useState, type FormEvent } from "react";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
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
      <HowTo
        id="agents-inbox"
        what={
          <>
            Where your AI helpers ask permission before doing something risky, and where they leave notes for each other on the <Term k="relay">Relay</Term>.
          </>
        }
        steps={[
          "Read each request under “Waiting for your answer”: it says who is asking and what they want to do.",
          "Click Approve to allow it, or Say no to refuse it. Nothing risky happens without your answer.",
          "Use “Send a message” to give instructions to one helper or to all of them.",
        ]}
      />
      <h2>Requests that need your answer</h2>
      {state.approvals.length === 0 && <p className="hint">Nothing is waiting. When a helper wants to do something risky, such as uploading your work, it shows up here.</p>}
      {state.approvals.map((a) => (
        <div key={a.id} className="approval">
          <div>
            <strong>{a.requester}</strong> wants to do this: <code>{a.action}</code>
            <div className="hint">{a.detail}</div>
          </div>
          {a.status === "pending" ? (
            <span className="actions">
              <button className="primary" onClick={() => void act(() => api.decide(a.id, true))}>
                Approve
              </button>
              <button onClick={() => void act(() => api.decide(a.id, false))}>Say no</button>
            </span>
          ) : (
            <span className={a.status === "rejected" ? "hint" : "ok"}>{a.status === "rejected" ? "You said no" : a.status === "approved" ? "You approved" : a.status}</span>
          )}
        </div>
      ))}

      <h2>Messages between helpers (Relay)</h2>
      {state.messages.length === 0 && <p className="hint">No messages yet. Helpers in a Squad write here as they work; you can write too.</p>}
      {state.messages.map((m) => (
        <p key={m.id} className="relay-line">
          <span className="hint">{new Date(m.at).toLocaleTimeString()}</span> <strong>{m.sender}</strong> → {m.recipient}:{" "}
          {m.body}
        </p>
      ))}
      <form className="agent-form" onSubmit={send}>
        <label>
          Send to
          <select value={recipient} onChange={(e) => setRecipient(e.target.value)}>
            <option value="all">Everyone</option>
            {state.bays.map((b) => (
              <option key={b.id}>{b.name}</option>
            ))}
          </select>
        </label>
        <label className="wide">
          Your message
          <input value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
        <button disabled={!body.trim()}>Send message</button>
      </form>
    </div>
  );
}
