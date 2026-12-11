import { useEffect, useRef, useState } from "react";
import { launchpadApi, type CofounderMessage, type Venture } from "../../ipc/launchpad";
import HowTo from "../../components/HowTo";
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
        else if (e.type === "fallback") update((p) => ({ notes: [...p.notes, `${e.from} did not answer (${e.reason})`] }));
        else {
          const tokens = e.input_tokens != null ? `AI usage: ${e.input_tokens} in, ${e.output_tokens ?? "?"} out (small pieces of words)` : "";
          setFootnote([tokens, e.truncated ? "the reply was cut off because it got too long. Ask it to continue." : ""].filter(Boolean).join(" · "));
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
    if ((await ask(`Delete the whole Cofounder conversation for "${venture.name}"? It cannot be brought back.`, { confirmLabel: "Delete conversation" })) === null) return;
    await launchpadApi.cofounderClear(id).then(() => setMessages([]), fail);
  }

  return (
    <div className="lp-chat">
      <div className="lp-section-head">
        <h2>Cofounder</h2>
        <button disabled={!messages.length || !!pending} onClick={() => void clear()}>
          Delete conversation
        </button>
      </div>
      <HowTo
        id="cofounder"
        what="A chat with an AI business partner. Before it answers, it is shown your brief, your latest War Room result, whether your landing page exists and how many real leads you have, so its advice is about your idea, not generic."
        steps={[
          "Type a question in the box at the bottom, for example “What should I charge?” or “Write a cold email to a plumber”.",
          "Press Enter to send. Shift+Enter starts a new line.",
          "It says so when it does not know something. Treat its answers as advice to think about, not facts.",
        ]}
      />
      <ProviderNotice />
      <div className="lp-messages chat">
        {!messages.length && !pending && <p className="hint">No messages yet. Ask about strategy, a change of direction, your page text or a cold email.</p>}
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
              <small>{pending.model || "Waiting for the AI…"}</small>
              {pending.notes.map((n) => (
                <p className="warn" key={n}>
                  {n}; trying your next AI account.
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
          placeholder="Ask a question, then press Enter"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {pending ? (
          <button onClick={() => void launchpadApi.cancel(pending.id)}>Stop the answer</button>
        ) : (
          <button className="primary" disabled={!draft.trim()} onClick={() => void send()}>
            Send question
          </button>
        )}
      </div>
    </div>
  );
}
