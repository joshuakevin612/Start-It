import { useEffect, useRef, useState } from "react";
import { launchpadApi, type CofounderMessage, type Venture } from "../../ipc/launchpad";
import { useStore } from "../../store";
import { ProviderNotice } from "./common";

type Pending = { id: string; question: string; reply: string; model: string; notes: string[] };

export default function Cofounder({ venture }: { venture: Venture }) {
  const { fail, ask } = useStore();
  const [messages, setMessages] = useState<CofounderMessage[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [draft, setDraft] = useState("");
  const [footnote, setFootnote] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const id = venture.id;

  useEffect(() => {
    launchpadApi.cofounderHistory(id).then(setMessages, fail);
  }, [id, fail]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, pending]);

  async function send() {
    const text = draft.trim();
    if (!text || pending) return;
    const rid = crypto.randomUUID();
    setDraft("");
    setFootnote("");
    setPending({ id: rid, question: text, reply: "", model: "", notes: [] });
    const update = (f: (p: Pending) => Partial<Pending>) => setPending((p) => (p?.id === rid ? { ...p, ...f(p) } : p));
    try {
      await launchpadApi.cofounderSend(id, rid, text, (e) => {
        if (e.type === "delta") update((p) => ({ reply: p.reply + e.text }));
        else if (e.type === "start") update(() => ({ model: e.model }));
        else if (e.type === "fallback") update((p) => ({ notes: [...p.notes, `${e.from} failed (${e.reason})`] }));
        else {
          const tokens = e.input_tokens != null ? `${e.input_tokens} in / ${e.output_tokens ?? "?"} out tokens` : "";
          setFootnote([tokens, e.truncated ? "reply was cut off at the length limit" : ""].filter(Boolean).join(" · "));
        }
      });
      setMessages(await launchpadApi.cofounderHistory(id));
    } catch (e) {
      if (!String(e).includes("stopped by you")) fail(e);
      setDraft(text); // nothing was saved, so hand the question back
    } finally {
      setPending(null);
    }
  }

  async function clear() {
    if ((await ask(`Delete the Cofounder conversation for ${venture.name}?`, { confirmLabel: "Delete" })) === null) return;
    await launchpadApi.cofounderClear(id).then(() => setMessages([]), fail);
  }

  return (
    <div className="lp-chat">
      <div className="lp-section-head">
        <h2>Cofounder</h2>
        <button disabled={!messages.length || !!pending} onClick={() => void clear()}>
          Clear conversation
        </button>
      </div>
      <p className="hint">
        The Cofounder is given your latest brief, the latest War Room result (and whether it is out of date), your landing page status and your real lead count. It should say so when something is not known.
      </p>
      <ProviderNotice />
      <div className="lp-messages chat">
        {!messages.length && !pending && <p className="hint">Ask about strategy, a pivot, your copy or a cold email.</p>}
        {messages.map((m, i) => (
          <div key={i} className={`message ${m.role}`}>
            <small>{m.role === "user" ? "You" : (m.model ?? "Cofounder")}</small>
            <p>{m.content}</p>
          </div>
        ))}
        {pending && (
          <>
            <div className="message user">
              <small>You</small>
              <p>{pending.question}</p>
            </div>
            <div className="message assistant">
              <small>{pending.model || "Waiting for a model…"}</small>
              {pending.notes.map((n) => (
                <p className="warn" key={n}>
                  {n}; trying the next provider.
                </p>
              ))}
              <p>{pending.reply}</p>
            </div>
          </>
        )}
        {footnote && <p className="hint">{footnote}</p>}
        <div ref={end} />
      </div>
      <div className="panel-form">
        <textarea
          rows={3}
          value={draft}
          placeholder="Message. Enter sends, Shift+Enter adds a line."
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {pending ? (
          <button onClick={() => void launchpadApi.cancel(pending.id)}>Stop</button>
        ) : (
          <button className="primary" disabled={!draft.trim()} onClick={() => void send()}>
            Send
          </button>
        )}
      </div>
    </div>
  );
}
