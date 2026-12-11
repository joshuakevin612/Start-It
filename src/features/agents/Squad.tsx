import { useEffect, useState, type FormEvent } from "react";
import { api, type AgentsState, type Finding, type Task } from "../../ipc";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import { STATUS_LABEL, parseList, parseTaskIds } from "../../lib/agents";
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
    const notes = await ask(`What needs to change in task #${task.id}? Your note goes back to the agent.`, { input: true, confirmLabel: "Send back with this note" });
    if (notes) await act(() => api.taskReview(workspaceId, task.id, false, notes));
  }

  async function remove(task: Task) {
    if ((await ask(`Delete task #${task.id}? An agent working on it will lose it.`, { confirmLabel: "Delete task" })) === null) return;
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
      <HowTo
        id="agents-squad"
        what={
          <>
            The <Term k="squad">Squad</Term> is your AI team. This page holds their task list, the check that proves work is really done, and the file locks that stop two
            helpers editing the same file.
          </>
        }
        steps={[
          <>Under “Check that work is really done”, enter the <Term k="verify">command that tests your project</Term> (for example npm test) and click Save.</>,
          "Start a Squad on the Bays tab, or add a task yourself under “Tasks”. Tell it which files it may edit.",
          "When a task shows “Waiting for review”, its tests passed. Click Approve if you are happy, or “Send back” with a note.",
          "Click “Install the safety checks” once so commits made in a terminal are also checked for passwords.",
        ]}
      />
      <h2>Check that work is really done</h2>
      <p className="hint">
        A task counts as done only after StartIt runs this command in your project folder and it passes. If you are not sure what to type, ask the Assistant or
        the person who built the project; for many projects it is “npm test”.
      </p>
      <form
        className="agent-form"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => api.setVerifyCommand(workspaceId, verify)).then((ok) => ok && say("Saved. StartIt will use this command to check work."));
        }}
      >
        <label className="wide">
          Command that checks your project
          <input placeholder="npm test" value={verify} onChange={(e) => setVerify(e.target.value)} />
        </label>
        <button disabled={verify.trim() === state.verify_command}>Save</button>
      </form>

      <h2>Gatekeeper (password check)</h2>
      <p className="hint">
        The <Term k="gatekeeper">Gatekeeper</Term> looks for passwords and keys before a version is saved, so they never end up in your project. Versions saved
        inside StartIt are always checked. The <Term k="hooks">safety checks</Term> below extend that to versions saved in a terminal, enforce file locks and hold
        an agent's attempts to upload your work until you approve. A helper that deliberately skips the checks can still get around them.
      </p>
      <div className="actions">
        <button disabled={state.hooks_installed} onClick={() => void act(() => api.installHooks(workspaceId))}>
          {state.hooks_installed ? "Safety checks installed" : "Install the safety checks"}
        </button>
        <button onClick={() => void act(async () => setFindings(await api.scanStaged(workspaceId)))}>
          Check files ready to save now
        </button>
      </div>
      {findings && findings.length === 0 && <p>No passwords or keys found in the files that are ready to save.</p>}
      {findings?.map((f) => (
        <p key={`${f.path}:${f.line}:${f.rule}`} className="warn">
          {f.path}
          {f.line > 0 && `:${f.line}`} — {f.rule} {f.preview}
        </p>
      ))}

      <h2>Tasks</h2>
      {state.tasks.length === 0 ? (
        <p className="hint">No tasks yet. Start a Squad on the Bays tab and its Lead will make them, or add one yourself with the form below.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Task</th>
              <th>Given to</th>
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
                    {[t.detail, t.paths.join(", "), t.depends_on.length ? `starts after task ${t.depends_on.join(", ")}` : "", t.summary]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                  {t.note && <pre className="note">{t.note}</pre>}
                </td>
                <td>{t.assignee || "any helper"}</td>
                <td className={t.status === "done" ? "ok" : undefined}>{STATUS_LABEL[t.status] ?? t.status}</td>
                <td className="actions">
                  {t.status === "review" && (
                    <>
                      <button onClick={() => void act(() => api.taskReview(workspaceId, t.id, true, ""))}>Approve</button>
                      <button onClick={() => void reject(t)}>Send back</button>
                    </>
                  )}
                  <button onClick={() => void remove(t)}>Delete task</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form className="agent-form" onSubmit={add}>
        {field("title", "What needs doing")}
        {field("detail", "More detail (optional)")}
        {field("assignee", "Which helper (optional)")}
        {field("paths", "Files it may edit, separated by commas")}
        {field("after", "Wait for task numbers (optional)")}
        <button disabled={!form.title.trim()}>Add this task</button>
      </form>

      <h2>File locks (<Term k="claim">Claims</Term>)</h2>
      {state.claims.length === 0 ? (
        <p className="hint">No files are locked right now. Helpers lock files while they edit them.</p>
      ) : (
        <table>
          <tbody>
            {state.claims.map((c) => (
              <tr key={c.id}>
                <td>{c.path}</td>
                <td>{c.owner}</td>
                <td>locked until {new Date(c.expires_at).toLocaleTimeString()}</td>
                <td>
                  <button onClick={() => void act(() => api.releaseClaims(workspaceId, c.owner))}>
                    Unlock everything held by {c.owner}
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
