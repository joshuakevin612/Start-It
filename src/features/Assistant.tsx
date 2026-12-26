import { useEffect, useRef, useState } from "react";
import HowTo from "../components/HowTo";
import { NeedFolder, NeedKey } from "../components/EmptyState";
import { api, type StoredMessage } from "../ipc";
import { useHasProvider } from "./launchpad/common";
import { baseName, segments } from "../lib/text";
import { useStore } from "../store";

type Pending = { id: string; workspaceId: string; question: string; reply: string; model: string; notes: string[] };

export default function Assistant() {
  const { workspace, tabs, active, fail, propose, ask } = useStore();
  const hasProvider = useHasProvider();
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [draft, setDraft] = useState("");
  const [includeFile, setIncludeFile] = useState(true);
  const [footnote, setFootnote] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const tab = tabs.find((t) => t.key === active);
  const file = tab?.kind === "file" ? tab : null;
  const workspaceId = workspace?.id;

  useEffect(() => {
    setMessages([]);
    setFootnote("");
    if (workspaceId) api.chatHistory(workspaceId).then(setMessages, fail);
  }, [workspaceId, fail]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, pending]);

  async function send() {
    const text = draft.trim();
    if (!text || !workspaceId || pending) return;
    const id = crypto.randomUUID();
    const context = includeFile && file ? { path: file.path, content: file.content } : null;
    setDraft("");
    setFootnote("");
    setPending({ id, workspaceId, question: text, reply: "", model: "", notes: [] });
    const update = (change: (p: Pending) => Partial<Pending>) =>
      setPending((p) => (p?.id === id ? { ...p, ...change(p) } : p));
    try {
      await api.chatSend(workspaceId, id, text, context, (e) => {
        if (e.type === "delta") update((p) => ({ reply: p.reply + e.text }));
        else if (e.type === "start") update(() => ({ model: e.model }));
        else if (e.type === "fallback") update((p) => ({ notes: [...p.notes, `${e.from} did not answer`] }));
        else {
          setFootnote(e.truncated ? "The answer got too long and was cut off. Ask it to continue." : "");
        }
      });
      if (useStore.getState().workspace?.id === workspaceId) setMessages(await api.chatHistory(workspaceId));
    } catch (e) {
      fail(e);
      setDraft(text); // nothing was saved, so hand the question back
    } finally {
      setPending(null);
    }
  }

  async function clear() {
    if (!workspaceId) return;
    const ok = await ask("Delete the whole conversation for this project? It cannot be brought back.", { confirmLabel: "Delete conversation" });
    if (ok === null) return;
    await api.chatClear(workspaceId).then(() => setMessages([]), fail);
  }

  const body = (content: string, target: string | null) =>
    segments(content).map((s, i) =>
      s.code ? (
        <div className="code" key={i}>
          <pre>{s.text}</pre>
          {target && (
            <button onClick={() => void propose(target, s.text)}>Show this as a change to {baseName(target)}</button>
          )}
        </div>
      ) : (
        <p key={i}>{s.text.trim()}</p>
      ),
    );

  const shown = pending && pending.workspaceId === workspaceId ? pending : null;

  return (
    <>
      <header className="panel-header">
        <span>Assistant</span>
        {messages.length > 0 && (
          <button disabled={!!pending} onClick={() => void clear()}>
            Delete conversation
          </button>
        )}
        <HowTo
          id="assistant"
          what="An AI you can ask about your project's files. It reads the file you have open, and it can suggest changes, but it never changes a file without your OK."
          steps={[
            "Open a file, then type a question below (for example “What does this file do?”).",
            "Press Enter to send. Shift+Enter starts a new line.",
            "If it suggests a change, press “Show this as a change” to see it first. Then use it or not.",
          ]}
        />
      </header>
      <div className="panel-body chat">
        {hasProvider === false && <NeedKey what="The Assistant" />}
        {!workspace && <NeedFolder what="The Assistant works on your project's files." />}
        {!messages.length && !shown && workspace && hasProvider !== false && (
          <p className="hint">Ask anything about your files.</p>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`message ${m.role}`}>
            <small>{m.role === "user" ? "You" : "Assistant"}</small>
            {body(m.content, m.context_path)}
          </div>
        ))}
        {shown && (
          <>
            <div className="message user">
              <small>You</small>
              <p>{shown.question}</p>
            </div>
            <div className="message assistant">
              <small>{shown.model ? "Assistant" : "Waiting for the AI…"}</small>
              {shown.notes.map((n) => (
                <p className="warn" key={n}>
                  {n}. Trying your next AI account.
                </p>
              ))}
              {body(shown.reply, null)}
            </div>
          </>
        )}
        {footnote && <p className="hint">{footnote}</p>}
        <div ref={end} />
      </div>
      <div className="panel-form">
        {file && (
          <label className="check">
            <input type="checkbox" checked={includeFile} onChange={(e) => setIncludeFile(e.target.checked)} />
            Let it read {baseName(file.path)}
          </label>
        )}
        <textarea
          rows={3}
          value={draft}
          placeholder={workspace ? "Ask a question, then press Enter" : "Open a project folder first"}
          disabled={!workspace}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {pending ? (
          <button onClick={() => void api.chatCancel(pending.id)}>Stop the answer</button>
        ) : (
          <button className="primary" disabled={!draft.trim() || !workspace} onClick={() => void send()}>
            Send question
          </button>
        )}
      </div>
    </>
  );
}
