import { ArrowUp, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { launchpadApi, type CofounderMessage, type Venture } from "../../ipc/launchpad";
import HowTo from "../../components/HowTo";
import { useStore } from "../../store";
import PageBar from "../journey/PageBar";
import { ProviderNotice } from "./common";

const STARTERS = ["What should I do this week?", "What should I charge?", "What is the weakest part of my idea?"];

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
        else if (e.type === "fallback") update((p) => ({ notes: [...p.notes, `${e.from} did not answer`] }));
        else {
          setFootnote(e.truncated ? "The answer got too long and was cut off. Ask it to continue." : "");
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
    if ((await ask(`Delete the whole conversation for "${venture.name}"? It cannot be brought back.`, { confirmLabel: "Delete conversation" })) === null) return;
    await launchpadApi.cofounderClear(id).then(() => setMessages([]), fail);
  }

  return (
    <>
      <PageBar title="Advice">
        <button disabled={!messages.length || !!pending} onClick={() => void clear()}>
          Delete conversation
        </button>
        <HowTo
          id="cofounder"
          what="A chat with an AI that has read your write-up, your latest review, whether your website exists and how many people signed up."
          steps={["Type a question and press Enter. Shift+Enter starts a new line.", "Treat its answers as advice to think about, not facts."]}
        />
      </PageBar>
      <div className="panel lp-chat">
      <ProviderNotice />
      <div className="lp-messages chat">
        {!messages.length && !pending && (
          <div className="starters">
            <h2>What do you want to talk through?</h2>
            {STARTERS.map((q) => (
              <button key={q} onClick={() => setDraft(q)}>
                {q}
              </button>
            ))}
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`message ${m.role}`}>
            <small>{m.role === "user" ? "You" : "Advisor"}</small>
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
              <small>{pending.model ? "Advisor" : "Waiting for the AI…"}</small>
              {pending.notes.map((n) => (
                <p className="warn" key={n}>
                  {n}. Trying your next AI account.
                </p>
              ))}
              <p>{pending.reply}</p>
            </div>
          </>
        )}
        {footnote && <p className="hint">{footnote}</p>}
        <div ref={end} />
      </div>
      <div className="composer">
        <textarea
          aria-label="Your question"
          rows={1}
          value={draft}
          placeholder="Ask a question"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {pending ? (
          <button title="Stop the answer" aria-label="Stop the answer" onClick={() => void launchpadApi.cancel(pending.id)}>
            <Square size={16} strokeWidth={1.8} />
          </button>
        ) : (
          <button className="primary" title="Send" aria-label="Send" disabled={!draft.trim()} onClick={() => void send()}>
            <ArrowUp size={17} strokeWidth={1.8} />
          </button>
        )}
      </div>
      </div>
    </>
  );
}
