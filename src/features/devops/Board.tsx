import { useState, type DragEvent, type FormEvent } from "react";
import { api } from "../../ipc";
import { devopsApi, type Card, type Column } from "../../ipc/devops";
import { useStore } from "../../store";
import { useAct, usePoll } from "./hooks";
import { PRIORITY, ago, formatDuration, when } from "./lib";

const COLUMNS: { id: Column; label: string; hint: string }[] = [
  { id: "todo", label: "To do", hint: "Not started" },
  { id: "doing", label: "Doing", hint: "In progress" },
  { id: "verifying", label: "Verifying", hint: "StartIt is running the tests" },
  { id: "review", label: "Review", hint: "Tests passed; waiting for the Critic or you" },
  { id: "done", label: "Done", hint: "Finished" },
];
const BLANK = { title: "", detail: "", assignee: "user", priority: "2", paths: "", after: "" };
const list = (s: string) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
const ids = (s: string) => list(s.replace(/#/g, "")).map(Number).filter((n) => Number.isInteger(n) && n > 0);

export default function Board({ workspaceId }: { workspaceId: string }) {
  const { ask, say } = useStore();
  const { data, reload } = usePoll(() => devopsApi.board(workspaceId), 2500);
  const act = useAct(reload);
  const [form, setForm] = useState(BLANK);
  const [editing, setEditing] = useState<Card | null>(null);
  const [dragging, setDragging] = useState<Card | null>(null);
  const [over, setOver] = useState<Column | null>(null);

  if (!data) return <p className="hint">Loading the board…</p>;
  const agents = [...new Set(data.cards.map((c) => c.assignee).filter((a) => a && a !== "user"))];

  const create = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      await devopsApi.createCard(workspaceId, {
        title: form.title,
        detail: form.detail,
        assignee: form.assignee,
        priority: Number(form.priority),
        paths: list(form.paths),
        depends_on: ids(form.after),
      });
      setForm(BLANK);
    });
  };

  const move = (card: Card, to: Column) => act(() => devopsApi.moveCard(workspaceId, card.id, to));

  const drop = (e: DragEvent, to: Column) => {
    e.preventDefault();
    setOver(null);
    if (dragging?.moves.includes(to)) void move(dragging, to);
    setDragging(null);
  };

  async function sendBack(card: Card) {
    const notes = await ask(`What must change in task #${card.id}?`, { input: true, confirmLabel: "Send back" });
    if (notes) await act(() => api.taskReview(workspaceId, card.id, false, notes));
  }

  async function remove(card: Card) {
    const running = card.status === "doing" || card.status === "verifying";
    const note = running && card.assignee ? ` ${card.assignee} may be working on it.` : "";
    if ((await ask(`Delete task #${card.id} "${card.title}"?${note}`, { confirmLabel: "Delete" })) === null) return;
    await act(() => api.taskDelete(workspaceId, card.id));
  }

  const m = data.metrics;
  return (
    <>
      <h2>Board</h2>
      <p className="hint">
        The same tasks your Squad agents work on. Tasks assigned to you move freely between To do, Doing and Done. Agent
        tasks reach Done only after StartIt runs the tests{data.verify_command ? ` (${data.verify_command})` : " (no test command is set yet; set one on the Tests page)"}{" "}
        and the Critic or you approve.
      </p>

      <div className="dv-tiles">
        {m.counts.map(([col, n]) => (
          <div className="dv-tile" key={col}>
            <b>{n}</b>
            <span>{COLUMNS.find((c) => c.id === col)?.label}</span>
          </div>
        ))}
        <div className="dv-tile">
          <b>{m.done_last_7_days}</b>
          <span>Done in the last 7 days</span>
        </div>
        <div className="dv-tile" title="Median time from creation to done, over finished tasks that recorded when they were created">
          <b>{m.median_cycle_ms === null ? "–" : formatDuration(m.median_cycle_ms)}</b>
          <span>{m.median_cycle_ms === null ? "Cycle time: not enough data" : `Median cycle time (${m.cycle_samples} task${m.cycle_samples === 1 ? "" : "s"})`}</span>
        </div>
      </div>

      <div className="dv-board" role="list">
        {COLUMNS.map((col) => {
          const cards = data.cards.filter((c) => c.status === col.id);
          const can = !!dragging?.moves.includes(col.id);
          return (
            <section
              key={col.id}
              role="listitem"
              aria-label={`${col.label}, ${cards.length} tasks`}
              className={`dv-col${over === col.id && can ? " drop" : ""}${dragging && !can ? " dim" : ""}`}
              onDragOver={(e) => can && (e.preventDefault(), setOver(col.id))}
              onDragLeave={() => setOver((o) => (o === col.id ? null : o))}
              onDrop={(e) => drop(e, col.id)}
            >
              <header title={col.hint}>
                {col.label} <span className="hint">{cards.length}</span>
              </header>
              {cards.length === 0 && <p className="hint dv-empty">Nothing here</p>}
              {cards.map((card) => (
                <article
                  key={card.id}
                  className={`dv-card p${card.priority}`}
                  draggable={card.moves.length > 0}
                  onDragStart={(e) => {
                    e.dataTransfer.setData("text/plain", String(card.id));
                    e.dataTransfer.effectAllowed = "move";
                    setDragging(card);
                  }}
                  onDragEnd={() => (setDragging(null), setOver(null))}
                >
                  <div className="dv-card-title">
                    <span className="hint">#{card.id}</span> {card.title}
                  </div>
                  <div className="dv-badges">
                    <span className="dv-badge">{card.assignee || "any agent"}</span>
                    <span className="dv-badge">{PRIORITY[card.priority]} priority</span>
                    {card.blocked_by.length > 0 && <span className="dv-badge warn">blocked by {card.blocked_by.map((i) => `#${i}`).join(", ")}</span>}
                  </div>
                  {card.detail && <div className="hint dv-detail">{card.detail}</div>}
                  {card.paths.length > 0 && <div className="hint">Files: {card.paths.join(", ")}</div>}
                  {card.summary && <div className="hint">Summary: {card.summary}</div>}
                  {card.note && <pre className="note">{card.note}</pre>}
                  <div className="dv-actions">
                    {card.moves.map((to) => (
                      <button key={to} title={`Move to ${to}`} onClick={() => void move(card, to)}>
                        → {COLUMNS.find((c) => c.id === to)?.label}
                      </button>
                    ))}
                    {card.editable && <button onClick={() => setEditing(card)}>Edit</button>}
                    {card.reviewable && (
                      <>
                        <button onClick={() => void act(() => api.taskReview(workspaceId, card.id, true, "")).then((ok) => ok && say(`Task #${card.id} approved`))}>Approve</button>
                        <button onClick={() => void sendBack(card)}>Send back</button>
                      </>
                    )}
                    <button onClick={() => void remove(card)}>Delete</button>
                  </div>
                </article>
              ))}
            </section>
          );
        })}
      </div>

      {editing && <EditCard key={editing.id} card={editing} agents={agents} close={() => setEditing(null)} save={(change) => act(() => devopsApi.editCard(workspaceId, editing.id, change)).then((ok) => ok && setEditing(null))} />}

      <h2>New task</h2>
      <form className="agent-form" onSubmit={create}>
        <label>
          Title
          <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </label>
        <label>
          Detail
          <input value={form.detail} onChange={(e) => setForm({ ...form, detail: e.target.value })} />
        </label>
        <label>
          Assigned to
          <input list="dv-assignees" value={form.assignee} onChange={(e) => setForm({ ...form, assignee: e.target.value })} placeholder="user, an agent name, or empty for any agent" />
        </label>
        <label>
          Priority
          <select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
            <option value="1">High</option>
            <option value="2">Normal</option>
            <option value="3">Low</option>
          </select>
        </label>
        <label>
          Files it may edit
          <input value={form.paths} onChange={(e) => setForm({ ...form, paths: e.target.value })} placeholder="src/a.ts, docs" />
        </label>
        <label>
          After tasks
          <input value={form.after} onChange={(e) => setForm({ ...form, after: e.target.value })} placeholder="1, 2" />
        </label>
        <datalist id="dv-assignees">
          <option value="user" />
          {agents.map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
        <button className="primary" disabled={!form.title.trim()}>
          Add task
        </button>
      </form>

      <div className="dv-two">
        <div>
          <h2>Project activity</h2>
          {data.activity.length === 0 ? (
            <p className="hint">No task activity recorded yet.</p>
          ) : (
            <ul className="dv-list">
              {data.activity.map((e) => (
                <li key={e.id}>
                  <span className="hint">{ago(e.at)}</span> {e.actor} {e.action} {e.target}
                  {e.outcome !== "ok" && <span className="warn"> — {e.outcome}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h2>Recent commits</h2>
          {data.commits.length === 0 ? (
            <p className="hint">No commits yet.</p>
          ) : (
            <ul className="dv-list">
              {data.commits.map((c) => (
                <li key={c.hash} title={when(c.at * 1000)}>
                  <code>{c.hash}</code> {c.subject} <span className="hint">{c.author}, {ago(c.at * 1000)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </>
  );
}

function EditCard({ card, agents, close, save }: { card: Card; agents: string[]; close: () => void; save: (c: { title: string; detail: string; assignee: string; priority: number }) => Promise<unknown> }) {
  const [f, setF] = useState({ title: card.title, detail: card.detail, assignee: card.assignee, priority: String(card.priority) });
  return (
    <form
      className="agent-form dv-edit"
      onSubmit={(e) => {
        e.preventDefault();
        void save({ ...f, priority: Number(f.priority) });
      }}
    >
      <b>Edit task #{card.id}</b>
      <label>
        Title
        <input autoFocus value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      </label>
      <label>
        Detail
        <input value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} />
      </label>
      <label>
        Assigned to
        <input list="dv-edit-assignees" value={f.assignee} onChange={(e) => setF({ ...f, assignee: e.target.value })} />
        <datalist id="dv-edit-assignees">
          <option value="user" />
          {agents.map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
      </label>
      <label>
        Priority
        <select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>
          <option value="1">High</option>
          <option value="2">Normal</option>
          <option value="3">Low</option>
        </select>
      </label>
      <button className="primary" disabled={!f.title.trim()}>
        Save
      </button>
      <button type="button" onClick={close}>
        Cancel
      </button>
    </form>
  );
}
