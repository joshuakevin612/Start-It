import { useEffect, useState, type FormEvent } from "react";
import { api, type AgentsState, type Finding, type Task } from "../../ipc";
import { parseList, parseTaskIds } from "../../lib/agents";
import { useStore } from "../../store";

type Props = { workspaceId: string; state: AgentsState; act: (action: () => Promise<unknown>) => Promise<boolean> };

const EMPTY = { title: "", detail: "", assignee: "", paths: "", after: "" };

export default function Squad({ workspaceId, state, act }: Props) {
  const { ask, say } = useStore();
  const [form, setForm] = useState(EMPTY);
  const [verify, setVerify] = useState(state.verify_command);
  const [findings, setFindings] = useState<Finding[] | null>(null);
  useEffect(() => setVerify(state.verify_command), [state.verify_command]);

  const add = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      await api.taskAdd(workspaceId, {
        title: form.title,
        detail: form.detail,
        assignee: form.assignee.trim(),
        paths: parseList(form.paths),
        depends_on: parseTaskIds(form.after),
      });
      setForm(EMPTY);
    });
  };

  async function reject(task: Task) {
    const notes = await ask(`What must change in task #${task.id}?`, { input: true, confirmLabel: "Send back" });
    if (notes) await act(() => api.taskReview(workspaceId, task.id, false, notes));
  }

  async function remove(task: Task) {
    if ((await ask(`Delete task #${task.id}?`, { confirmLabel: "Delete" })) === null) return;
    await act(() => api.taskDelete(workspaceId, task.id));
  }

  const field = (key: keyof typeof EMPTY, label: string) => (
    <label>
      {label}
      <input value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </label>
  );

  return (
    <div className="page">
      <h2>Verification</h2>
      <p className="hint">A task counts as done only after StartIt runs this command in the folder (with cmd on Windows) and it succeeds.</p>
      <form
        className="agent-form"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => api.setVerifyCommand(workspaceId, verify)).then((ok) => ok && say("Test command saved"));
        }}
      >
        <label className="wide">
          Test command
          <input placeholder="npm test" value={verify} onChange={(e) => setVerify(e.target.value)} />
        </label>
        <button disabled={verify.trim() === state.verify_command}>Save</button>
      </form>

      <h2>Gatekeeper</h2>
      <p className="hint">
        Commits made in StartIt are always scanned. The git hooks also scan commits made in terminals, enforce Claims and
        hold agent pushes for your approval. An agent that deliberately skips hooks can still get around them.
      </p>
      <div className="actions">
        <button disabled={state.hooks_installed} onClick={() => void act(() => api.installHooks(workspaceId))}>
          {state.hooks_installed ? "Git hooks installed" : "Install git hooks"}
        </button>
        <button onClick={() => void act(async () => setFindings(await api.scanStaged(workspaceId)))}>
          Scan staged changes
        </button>
      </div>
      {findings && findings.length === 0 && <p>Nothing found in the staged changes.</p>}
      {findings?.map((f) => (
        <p key={`${f.path}:${f.line}:${f.rule}`} className="warn">
          {f.path}
          {f.line > 0 && `:${f.line}`} — {f.rule} {f.preview}
        </p>
      ))}

      <h2>Tasks</h2>
      {state.tasks.length === 0 ? (
        <p className="hint">No tasks yet. Start a Squad, or add one below.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Task</th>
              <th>Agent</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {state.tasks.map((t) => (
              <tr key={t.id}>
                <td>{t.id}</td>
                <td>
                  <div>{t.title}</div>
                  <div className="hint">
                    {[t.detail, t.paths.join(", "), t.depends_on.length ? `after ${t.depends_on.join(", ")}` : "", t.summary]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                  {t.note && <pre className="note">{t.note}</pre>}
                </td>
                <td>{t.assignee || "anyone"}</td>
                <td className={t.status === "done" ? "ok" : undefined}>{t.status}</td>
                <td className="actions">
                  {t.status === "review" && (
                    <>
                      <button onClick={() => void act(() => api.taskReview(workspaceId, t.id, true, ""))}>Approve</button>
                      <button onClick={() => void reject(t)}>Send back</button>
                    </>
                  )}
                  <button onClick={() => void remove(t)}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form className="agent-form" onSubmit={add}>
        {field("title", "Title")}
        {field("detail", "Detail")}
        {field("assignee", "Agent (optional)")}
        {field("paths", "Files it may edit")}
        {field("after", "After tasks")}
        <button disabled={!form.title.trim()}>Add task</button>
      </form>

      <h2>Claims</h2>
      {state.claims.length === 0 ? (
        <p className="hint">No files are claimed.</p>
      ) : (
        <table>
          <tbody>
            {state.claims.map((c) => (
              <tr key={c.id}>
                <td>{c.path}</td>
                <td>{c.owner}</td>
                <td>until {new Date(c.expires_at).toLocaleTimeString()}</td>
                <td>
                  <button onClick={() => void act(() => api.releaseClaims(workspaceId, c.owner))}>
                    Release all of {c.owner}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
