import { useState, type FormEvent } from "react";
import { api, type AgentsState } from "../../ipc";
import { helperName } from "../../lib/names";
import { ago } from "../devops/lib";

type Props = { workspaceId: string; state: AgentsState; act: (action: () => Promise<unknown>) => Promise<boolean> };

const ANSWER: Record<string, string> = { approved: "You allowed it", rejected: "You did not allow it", used: "Allowed and done", consumed: "Allowed and done" };
const WANTS: Record<string, string> = { deploy: "put your work online", push: "upload your saved versions", "git.push": "upload your saved versions" };

/** What helpers ask you, and what they tell each other. */
export default function Inbox({ workspaceId, state, act }: Props) {
  const [recipient, setRecipient] = useState("all");
  const [body, setBody] = useState("");
  const waiting = state.approvals.filter((a) => a.status === "pending");
  const answered = state.approvals.filter((a) => a.status !== "pending");

  const send = (e: FormEvent) => {
    e.preventDefault();
    void act(() => api.relayPost(workspaceId, recipient, body)).then((ok) => ok && setBody(""));
  };

  return (
    <div className="split inbox">
      <section className="panel">
        <h2>Needs your answer</h2>
        {waiting.length === 0 && <p className="hint">Nothing is waiting for you.</p>}
        {waiting.map((a) => (
          <article key={a.id} className="approval">
            <p>
              <b>{helperName(a.requester)}</b> wants to {WANTS[a.action] ?? a.action}
            </p>
            {a.detail && <p className="hint">“{a.detail}”</p>}
            <div className="actions">
              <button className="primary" onClick={() => void act(() => api.decide(a.id, true))}>
                Allow
              </button>
              <button onClick={() => void act(() => api.decide(a.id, false))}>Don’t allow</button>
            </div>
          </article>
        ))}
        {answered.length > 0 && (
          <>
            <h3>Answered</h3>
            <ul className="rows">
              {answered.map((a) => (
                <li key={a.id}>
                  <span>
                    {helperName(a.requester)}: {WANTS[a.action] ?? a.action}
                  </span>
                  <span className="quiet">{ANSWER[a.status] ?? a.status}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      <section className="panel messages">
        <h2>Messages</h2>
        <div className="message-list">
          {state.messages.length === 0 && <p className="hint">No messages yet.</p>}
          {state.messages.map((m) => (
            <article key={m.id}>
              <small>
                <b>{helperName(m.sender)}</b> to {helperName(m.recipient).replace(/^(You|Everyone)$/, (w) => w.toLowerCase())} · {ago(m.at)}
              </small>
              <p>{m.body}</p>
            </article>
          ))}
        </div>
        <form className="message-form" onSubmit={send}>
          <select aria-label="Send to" value={recipient} onChange={(e) => setRecipient(e.target.value)}>
            <option value="all">Everyone</option>
            {state.bays.map((b) => (
              <option key={b.id} value={b.name}>
                {helperName(b.name)}
              </option>
            ))}
          </select>
          <input aria-label="Your message" placeholder="Write a message" value={body} onChange={(e) => setBody(e.target.value)} />
          <button disabled={!body.trim()}>Send</button>
        </form>
      </section>
    </div>
  );
}
