import { Plus } from "lucide-react";
import { useEffect, useState, type DragEvent, type FormEvent } from "react";
import More from "../../components/More";
import HowTo from "../../components/HowTo";
import { api } from "../../ipc";
import { devopsApi, type Card, type CardEdit, type Column } from "../../ipc/devops";
import { TASK_STATES, helperName } from "../../lib/names";
import { plainAction, plainActor } from "../../lib/readable";
import { goTo } from "../../nav";
import { useStore } from "../../store";
import PageBar from "../journey/PageBar";
import { useAct, usePoll } from "./hooks";
import { PRIORITY, ago } from "./lib";

const COLUMNS: { id: Column; hint: string }[] = [
  { id: "todo", hint: "Not started" },
  { id: "doing", hint: "Someone is on it" },
  { id: "verifying", hint: "StartIt is checking that the work holds up" },
  { id: "review", hint: "The checks passed. Look at the work and say yes or send it back" },
  { id: "done", hint: "Finished" },
];
const BLANK = { title: "", detail: "", assignee: "user", priority: "2", paths: "" };
const list = (s: string) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);

function Who({ value, helpers, onChange }: { value: string; helpers: string[]; onChange: (who: string) => void }) {
  return (
    <label>
      <span>Who does it</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="user">You</option>
        <option value="">Any AI helper</option>
        {helpers.map((h) => (
          <option key={h} value={h}>
            {helperName(h)}
          </option>
        ))}
      </select>
    </label>
  );
}

function Importance({ value, onChange }: { value: string; onChange: (priority: string) => void }) {
  return (
    <label>
      <span>How important</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {[1, 2, 3].map((p) => (
          <option key={p} value={p}>
            {PRIORITY[p]}
          </option>
        ))}
      </select>
    </label>
  );
}

export default function Board({ workspaceId }: { workspaceId: string }) {
  const { ask, say } = useStore();
  const { data, reload } = usePoll(() => devopsApi.board(workspaceId), 2500);
  const act = useAct(reload);
  const [form, setForm] = useState(BLANK);
  const [after, setAfter] = useState<number[]>([]);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Card | null>(null);
  const [dragging, setDragging] = useState<Card | null>(null);
  const [over, setOver] = useState<Column | null>(null);
  const [running, setRunning] = useState<string[]>([]);
  useEffect(() => void api.agentsState(workspaceId).then((s) => setRunning(s.bays.map((b) => b.name)), () => {}), [workspaceId]);

  if (!data) return <PageBar title="To-do" />;
  const helpers = [...new Set([...running, ...data.cards.map((c) => c.assignee).filter((a) => a && a !== "user")])];
  const title = (id: number) => data.cards.find((c) => c.id === id)?.title ?? "a task that was deleted";
  const open = data.cards.filter((c) => c.status !== "done");

  const create = (e: FormEvent) => {
    e.preventDefault();
    void act(() =>
      devopsApi.createCard(workspaceId, { title: form.title, detail: form.detail, assignee: form.assignee, priority: Number(form.priority), paths: list(form.paths), depends_on: after }),
    ).then((ok) => ok && (setForm(BLANK), setAfter([]), setAdding(false)));
  };

  const move = (card: Card, to: Column) => act(() => devopsApi.moveCard(workspaceId, card.id, to));

  const drop = (e: DragEvent, to: Column) => {
    e.preventDefault();
    setOver(null);
    if (dragging?.moves.includes(to)) void move(dragging, to);
    setDragging(null);
  };

  async function sendBack(card: Card) {
    const notes = await ask(`What needs to change in “${card.title}”? ${helperName(card.assignee)} gets your note.`, { input: true, confirmLabel: "Send back" });
    if (notes) await act(() => api.taskReview(workspaceId, card.id, false, notes));
  }

  async function remove(card: Card) {
    const busy = (card.status === "doing" || card.status === "verifying") && card.assignee !== "user";
    if ((await ask(`Delete “${card.title}”?${busy ? ` ${helperName(card.assignee)} may be working on it right now.` : ""} This cannot be undone.`, { confirmLabel: "Delete" })) === null) return;
    await act(() => api.taskDelete(workspaceId, card.id));
  }

  return (
    <>
      <PageBar title="To-do">
        <button className="step-next" onClick={() => (setAdding(!adding), setEditing(null))}>
          {adding ? "Close" : <><Plus size={16} strokeWidth={1.6} aria-hidden="true" />Add a task</>}
        </button>
        <HowTo
          id="board"
          what="Everything that still has to happen in this project, for you and for your AI helpers."
          steps={[
            "Press “Add a task” and say what needs doing.",
            "Drag your own tasks to “Doing” and “Done”, or open one and use its buttons.",
            "A helper’s task moves by itself. When it reaches “Needs your OK”, look at the work and say yes or send it back.",
          ]}
        />
      </PageBar>
      {adding && (
        <form className="panel task-form" onSubmit={create}>
          <label className="wide">
            <span>What needs doing?</span>
            <input autoFocus value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </label>
          <Who value={form.assignee} helpers={helpers} onChange={(assignee) => setForm({ ...form, assignee })} />
          <Importance value={form.priority} onChange={(priority) => setForm({ ...form, priority })} />
          <More label="More options">
            <div className="field-stack">
              <label>
                <span>Details</span>
                <textarea rows={3} value={form.detail} onChange={(e) => setForm({ ...form, detail: e.target.value })} />
              </label>
              {form.assignee !== "user" && (
                <label>
                  <span>Files or folders it may change</span>
                  <input value={form.paths} placeholder="Leave empty for any. Put commas between names" onChange={(e) => setForm({ ...form, paths: e.target.value })} />
                </label>
              )}
              {open.length > 0 && (
                <fieldset className="after">
                  <legend>Start only when these are done</legend>
                  {open.map((c) => (
                    <label key={c.id} className="check">
                      <input type="checkbox" checked={after.includes(c.id)} onChange={(e) => setAfter(e.target.checked ? [...after, c.id] : after.filter((i) => i !== c.id))} />
                      {c.title}
                    </label>
                  ))}
                </fieldset>
              )}
            </div>
          </More>
          <button className="primary" disabled={!form.title.trim()}>
            Add task
          </button>
        </form>
      )}
      {editing && (
        <EditCard
          key={editing.id}
          card={editing}
          helpers={helpers}
          close={() => setEditing(null)}
          save={(change) => act(() => devopsApi.editCard(workspaceId, editing.id, change)).then((ok) => ok && setEditing(null))}
        />
      )}
      {!data.verify_command && data.cards.some((c) => c.assignee !== "user" && c.status !== "done") && (
        <div className="panel dock">
          <span>Helpers can’t finish a task until StartIt knows how to check their work.</span>
          <button onClick={() => goTo("tests")}>Set up checks</button>
        </div>
      )}

      {data.cards.length === 0 ? (
        !adding && (
          <div className="panel blank grow">
            <p>Nothing to do yet</p>
            <button className="primary" onClick={() => setAdding(true)}>
              Add a task
            </button>
          </div>
        )
      ) : (
        <div className="board" role="list">
          {COLUMNS.map((col) => {
            const cards = data.cards.filter((c) => c.status === col.id);
            const can = !!dragging?.moves.includes(col.id);
            return (
              <section
                key={col.id}
                role="listitem"
                aria-label={`${TASK_STATES[col.id]}, ${cards.length} tasks`}
                className={`board-col${over === col.id && can ? " drop" : ""}${dragging && !can && dragging.status !== col.id ? " dim" : ""}`}
                onDragOver={(e) => can && (e.preventDefault(), setOver(col.id))}
                onDragLeave={() => setOver((o) => (o === col.id ? null : o))}
                onDrop={(e) => drop(e, col.id)}
              >
                <header title={col.hint}>
                  {TASK_STATES[col.id]} <span className="quiet">{cards.length || ""}</span>
                </header>
                {cards.map((card) => (
                  <article
                    key={card.id}
                    className="card"
                    draggable={card.moves.length > 0}
                    onDragStart={(e) => {
                      e.dataTransfer.setData("text/plain", String(card.id));
                      e.dataTransfer.effectAllowed = "move";
                      setDragging(card);
                    }}
                    onDragEnd={() => (setDragging(null), setOver(null))}
                  >
                    <details>
                      <summary>
                        <b>{card.title}</b>
                        <span className="quiet">
                          {helperName(card.assignee)}
                          {card.priority === 1 && <em> · Important</em>}
                          {card.blocked_by.length > 0 && ` · Waits for “${title(card.blocked_by[0])}”${card.blocked_by.length > 1 ? ` and ${card.blocked_by.length - 1} more` : ""}`}
                        </span>
                      </summary>
                      {card.detail && <p>{card.detail}</p>}
                      {card.paths.length > 0 && <p className="hint">May change: {card.paths.join(", ")}</p>}
                      {card.summary && <p className="hint">What was done: {card.summary}</p>}
                      {card.note && <pre className="note">{card.note}</pre>}
                      <div className="actions">
                        {card.moves.map((to) => (
                          <button key={to} onClick={() => void move(card, to)}>
                            {to === "done" ? "Mark as done" : to === "doing" ? "Start" : `Move to ${TASK_STATES[to]}`}
                          </button>
                        ))}
                        {card.reviewable && <button onClick={() => void sendBack(card)}>Send back</button>}
                        {card.editable && (
                          <button className="plain" onClick={() => (setEditing(card), setAdding(false))}>
                            Edit
                          </button>
                        )}
                        <button className="plain danger" onClick={() => void remove(card)}>
                          Delete
                        </button>
                      </div>
                    </details>
                    {card.reviewable && (
                      <button className="primary card-ok" onClick={() => void act(() => api.taskReview(workspaceId, card.id, true, "")).then((ok) => ok && say("Marked as done"))}>
                        Looks good
                      </button>
                    )}
                  </article>
                ))}
              </section>
            );
          })}
        </div>
      )}

      {data.activity.length > 0 && (
        <div className="panel extras">
          <More label="What happened lately">
            <ul className="rows">
              {data.activity.map((e) => (
                <li key={e.id}>
                  <span>
                    {plainAction(e.action)}
                    {e.outcome.startsWith("failed") && <span className="warn"> (did not work)</span>}
                  </span>
                  <span className="quiet">
                    {plainActor(e.actor)}, {ago(e.at)}
                  </span>
                </li>
              ))}
            </ul>
          </More>
        </div>
      )}
    </>
  );
}

function EditCard({ card, helpers, close, save }: { card: Card; helpers: string[]; close: () => void; save: (c: CardEdit) => Promise<unknown> }) {
  const [f, setF] = useState({ title: card.title, detail: card.detail, assignee: card.assignee, priority: String(card.priority) });
  return (
    <form
      className="panel task-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save({ ...f, priority: Number(f.priority) });
      }}
    >
      <label className="wide">
        <span>What needs doing?</span>
        <input autoFocus value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      </label>
      <Who value={f.assignee} helpers={helpers} onChange={(assignee) => setF({ ...f, assignee })} />
      <Importance value={f.priority} onChange={(priority) => setF({ ...f, priority })} />
      <label className="full">
        <span>Details</span>
        <textarea rows={3} value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} />
      </label>
      <div className="actions">
        <button className="primary" disabled={!f.title.trim()}>
          Save changes
        </button>
        <button type="button" className="plain" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}
