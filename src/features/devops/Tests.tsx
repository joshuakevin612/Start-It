import { useEffect, useState } from "react";
import { devopsApi, type Review, type ReviewScope, type TestRun } from "../../ipc/devops";
import { useStore } from "../../store";
import { useAct, usePoll } from "./hooks";
import { ago, formatDuration, when } from "./lib";

const SCOPES: { id: ReviewScope; label: string }[] = [
  { id: "staged", label: "Staged changes" },
  { id: "working", label: "Uncommitted changes to tracked files" },
  { id: "last_commit", label: "Last commit" },
];

export default function Tests({ workspaceId }: { workspaceId: string }) {
  const { say, ask } = useStore();
  const { data, reload } = usePoll(() => devopsApi.tests(workspaceId), 1500);
  const reviews = usePoll(() => devopsApi.reviews(workspaceId), null);
  const act = useAct(reload);
  const [command, setCommand] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const saved = data?.verify_command;
  useEffect(() => {
    if (saved !== undefined) setCommand(saved);
  }, [saved]);
  // Emergency stop ends a run or review from outside this page.
  useEffect(() => {
    const again = () => void reload().catch(() => {});
    window.addEventListener("startit:stopped", again);
    return () => window.removeEventListener("startit:stopped", again);
  }, [reload]);

  if (!data) return <p className="hint">Loading…</p>;
  const running = data.running;

  return (
    <>
      <h2>Tests</h2>
      <p className="hint">
        Runs your test command in the folder (with cmd on Windows) and keeps every result. It is the same command StartIt uses to
        verify agent work on the Board.
      </p>
      <form
        className="agent-form"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => devopsApi.setTestCommand(workspaceId, command)).then((ok) => ok && say("Test command saved"));
        }}
      >
        <label className="wide">
          Test command
          <input placeholder="npm test" value={command} onChange={(e) => setCommand(e.target.value)} />
        </label>
        <button disabled={command.trim() === data.verify_command}>Save</button>
      </form>

      <div className="dv-row">
        {running ? (
          <>
            <button onClick={() => void act(() => devopsApi.stopTests(workspaceId))}>Stop the running tests</button>
            <span role="status">
              Running ({running.trigger === "commit" ? "after a new commit" : "started by you"}) since {when(running.started_at)}…
            </span>
          </>
        ) : (
          <button
            className="primary"
            disabled={!data.verify_command || command.trim() !== data.verify_command}
            title={data.verify_command ? "" : "Set a test command first"}
            onClick={() => void act(() => devopsApi.runTests(workspaceId))}
          >
            Run tests
          </button>
        )}
        <label className="check" title="Checks for a new commit every few seconds while StartIt is open">
          <input
            type="checkbox"
            checked={data.auto}
            disabled={!data.is_repo}
            onChange={(e) => void act(() => devopsApi.setAutoTests(workspaceId, e.target.checked))}
          />
          Run tests after every new commit
        </label>
      </div>
      {data.auto && <p className="hint">Only while StartIt is open. Commits made before you turned this on are not tested.</p>}
      {!data.is_repo && <p className="hint">Automatic runs need a git repository with at least one commit.</p>}

      <h2>Results</h2>
      {data.history.length === 0 ? (
        <p className="hint">No test runs yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Result</th>
              <th>When</th>
              <th>Trigger</th>
              <th>Commit</th>
              <th>Time</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.history.map((r) => (
              <RunRow key={r.id} run={r} open={open === r.id} toggle={() => setOpen(open === r.id ? null : r.id)} />
            ))}
          </tbody>
        </table>
      )}

      <ReviewPanel
        workspaceId={workspaceId}
        reviews={reviews.data}
        refresh={reviews.reload}
        confirmLarge={async () => (await ask("Send this diff to your model provider for review? Secrets are replaced first.", { confirmLabel: "Review" })) !== null}
      />
    </>
  );
}

function RunRow({ run, open, toggle }: { run: TestRun; open: boolean; toggle: () => void }) {
  return (
    <>
      <tr>
        <td className={run.passed ? "ok" : "warn"}>{run.passed ? "Passed" : `Failed${run.exit_code === null ? "" : ` (exit ${run.exit_code})`}`}</td>
        <td title={when(run.at)}>{ago(run.at)}</td>
        <td>{run.trigger === "commit" ? "new commit" : "manual"}</td>
        <td>{run.head ? <code>{run.head.slice(0, 7)}</code> : "–"}</td>
        <td>{formatDuration(run.duration_ms)}</td>
        <td>
          <button aria-expanded={open} onClick={toggle}>
            {open ? "Hide output" : "Output"}
          </button>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={6}>
            <div className="hint">{run.command}</div>
            <pre className="note dv-output">{run.output || "(no output)"}</pre>
            <div className="hint">Shows the end of the output with secrets replaced.</div>
          </td>
        </tr>
      )}
    </>
  );
}

function ReviewPanel({
  workspaceId,
  reviews,
  refresh,
  confirmLarge,
}: {
  workspaceId: string;
  reviews: Review[] | null;
  refresh: () => Promise<void>;
  confirmLarge: () => Promise<boolean>;
}) {
  const { fail, say, openFile } = useStore();
  const [scope, setScope] = useState<ReviewScope>("working");
  const [request, setRequest] = useState<string | null>(null);

  async function run() {
    if (!(await confirmLarge())) return;
    const id = crypto.randomUUID();
    setRequest(id);
    try {
      await devopsApi.runReview(workspaceId, scope, id);
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setRequest(null);
    }
  }

  async function toTask(review: Review, index: number) {
    try {
      const id = await devopsApi.findingToTask(workspaceId, review.id, index);
      say(`Added task #${id} to the Board`);
    } catch (e) {
      fail(e);
    }
  }

  return (
    <>
      <h2>AI code review</h2>
      <p className="hint">
        Sends a diff, with secrets replaced and cut to about 60,000 characters, to your model provider. The model can be wrong:
        treat findings as leads to check.
      </p>
      <div className="dv-row">
        <select aria-label="What to review" value={scope} disabled={!!request} onChange={(e) => setScope(e.target.value as ReviewScope)} style={{ width: "auto" }}>
          {SCOPES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        {request ? (
          <>
            <button onClick={() => void devopsApi.cancelRequest(request)}>Cancel</button>
            <span role="status">Reviewing…</span>
          </>
        ) : (
          <button className="primary" onClick={() => void run()}>
            Review
          </button>
        )}
      </div>
      {reviews?.length === 0 && <p className="hint">No reviews yet.</p>}
      {reviews?.map((r) => (
        <section key={r.id} className="dv-review">
          <div className="hint">
            {SCOPES.find((s) => s.id === r.scope)?.label} · {when(r.at)} · {r.model}
            {r.head && ` · at ${r.head.slice(0, 7)}`}
          </div>
          <p>{r.summary}</p>
          {r.findings.length === 0 && <p className="hint">No findings.</p>}
          {r.findings.map((f, i) => (
            <div key={i} className={`dv-finding ${f.severity}`}>
              <div>
                <span className={`dv-badge sev-${f.severity}`}>{f.severity}</span> <b>{f.title}</b>
              </div>
              <div className="hint">
                {f.file ? (
                  <button className="link" onClick={() => void openFile(f.file, f.line ?? undefined)} title="Open in the editor">
                    {f.file}
                    {f.line ? `:${f.line}` : ""}
                  </button>
                ) : (
                  "no file given"
                )}
              </div>
              {f.detail && <div>{f.detail}</div>}
              {f.suggestion && <div className="hint">Suggestion: {f.suggestion}</div>}
              <button onClick={() => void toTask(r, i)}>Create task</button>
            </div>
          ))}
        </section>
      ))}
    </>
  );
}
