import { useEffect, useState } from "react";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import { devopsApi, type Review, type ReviewScope, type TestRun } from "../../ipc/devops";
import { useStore } from "../../store";
import { useAct, usePoll } from "./hooks";
import { ago, formatDuration, when } from "./lib";

const SCOPES: { id: ReviewScope; label: string }[] = [
  { id: "staged", label: "Files marked ready to save" },
  { id: "working", label: "All changes since the last saved version" },
  { id: "last_commit", label: "The last saved version" },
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
      <HowTo
        id="tests"
        what={
          <>
            Checks that your project still works. You give StartIt a <Term k="verify">test command</Term> (one line that runs your project's checks); StartIt runs it and keeps every result. It also uses the same check to prove that work done by AI helpers is really finished.
          </>
        }
        steps={[
          "Type your test command below (for many projects it is “npm test”) and click “Save this command”. Not sure? Ask the Assistant, or the person who built the project.",
          "Click “Run the tests now”. The result appears under “Results”, marked as passed or failed.",
          "Click “Show output” on a result to see exactly what the check said.",
          "Optionally tick “Run the tests after every saved version” to check automatically.",
          "Further down, “AI code review” asks an AI to read your recent changes and point out possible problems.",
        ]}
      />
      <form
        className="agent-form"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => devopsApi.setTestCommand(workspaceId, command)).then((ok) => ok && say("Saved. This is now the command StartIt uses to check your project."));
        }}
      >
        <label className="wide">
          Test command (the line that checks your project)
          <input placeholder="npm test" value={command} onChange={(e) => setCommand(e.target.value)} />
        </label>
        <button disabled={command.trim() === data.verify_command}>Save this command</button>
      </form>

      <div className="dv-row">
        {running ? (
          <>
            <button onClick={() => void act(() => devopsApi.stopTests(workspaceId))}>Stop the tests that are running</button>
            <span role="status">
              Running ({running.trigger === "commit" ? "after a new saved version" : "started by you"}) since {when(running.started_at)}…
            </span>
          </>
        ) : (
          <button
            className="primary"
            disabled={!data.verify_command || command.trim() !== data.verify_command}
            title={data.verify_command ? "" : "Type and save a test command first"}
            onClick={() => void act(() => devopsApi.runTests(workspaceId))}
          >
            Run the tests now
          </button>
        )}
        <label className="check" title="StartIt looks for a newly saved version every few seconds while it is running, even in the tray">
          <input
            type="checkbox"
            checked={data.auto}
            disabled={!data.is_repo}
            onChange={(e) => void act(() => devopsApi.setAutoTests(workspaceId, e.target.checked))}
          />
          Run the tests after every saved version
        </label>
      </div>
      {data.auto && <p className="hint">Works while StartIt is running, even in the tray. Versions saved before you turned this on are not tested.</p>}
      {!data.is_repo && <p className="hint">Automatic runs need the Git page to be set up with at least one saved version.</p>}

      <h2>Results</h2>
      {data.history.length === 0 ? (
        <p className="hint">No tests have been run yet. Save a test command above, then click “Run the tests now”.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Result</th>
              <th>When</th>
              <th>Started by</th>
              <th>Saved version</th>
              <th>Took</th>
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
        confirmLarge={async () => (await ask("This sends a copy of your recent changes to your AI company so it can review them. Passwords and keys are blanked out first. Continue?", { confirmLabel: "Send for review" })) !== null}
      />
    </>
  );
}

function RunRow({ run, open, toggle }: { run: TestRun; open: boolean; toggle: () => void }) {
  return (
    <>
      <tr>
        <td className={run.passed ? "ok" : "warn"}>{run.passed ? "Passed" : `Failed${run.exit_code === null ? "" : ` (error code ${run.exit_code})`}`}</td>
        <td title={when(run.at)}>{ago(run.at)}</td>
        <td>{run.trigger === "commit" ? "a new saved version" : "you"}</td>
        <td>{run.head ? <code>{run.head.slice(0, 7)}</code> : "–"}</td>
        <td>{formatDuration(run.duration_ms)}</td>
        <td>
          <button aria-expanded={open} onClick={toggle}>
            {open ? "Hide output" : "Show output"}
          </button>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={6}>
            <div className="hint">{run.command}</div>
            <pre className="note dv-output">{run.output || "(no output)"}</pre>
            <div className="hint">Shows the end of the output, with passwords and keys blanked out.</div>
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
        Sends your changes (<Term k="diff">what changed</Term>), with passwords and keys blanked out and shortened to about 60,000 characters, to your AI company, and lists possible problems.
        The AI can be wrong: treat its findings as hints to check, not facts.
      </p>
      <div className="dv-row">
        <select aria-label="What the AI should review" value={scope} disabled={!!request} onChange={(e) => setScope(e.target.value as ReviewScope)} style={{ width: "auto" }}>
          {SCOPES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        {request ? (
          <>
            <button onClick={() => void devopsApi.cancelRequest(request)}>Cancel the review</button>
            <span role="status">Reviewing…</span>
          </>
        ) : (
          <button className="primary" onClick={() => void run()}>
            Start the review
          </button>
        )}
      </div>
      {reviews?.length === 0 && <p className="hint">No review yet. Choose what to review and click “Start the review”. It needs an AI key on the Keys page.</p>}
      {reviews?.map((r) => (
        <section key={r.id} className="dv-review">
          <div className="hint">
            {SCOPES.find((s) => s.id === r.scope)?.label} · {when(r.at)} · {r.model}
            {r.head && ` · at ${r.head.slice(0, 7)}`}
          </div>
          <p>{r.summary}</p>
          {r.findings.length === 0 && <p className="hint">The AI found nothing to point out.</p>}
          {r.findings.map((f, i) => (
            <div key={i} className={`dv-finding ${f.severity}`}>
              <div>
                <span className={`dv-badge sev-${f.severity}`}>{f.severity}</span> <b>{f.title}</b>
              </div>
              <div className="hint">
                {f.file ? (
                  <button className="link" onClick={() => void openFile(f.file, f.line ?? undefined)} title="Open this file in the editor">
                    {f.file}
                    {f.line ? `:${f.line}` : ""}
                  </button>
                ) : (
                  "no file named"
                )}
              </div>
              {f.detail && <div>{f.detail}</div>}
              {f.suggestion && <div className="hint">Suggestion: {f.suggestion}</div>}
              <button onClick={() => void toTask(r, i)}>Turn this into a Board task</button>
            </div>
          ))}
        </section>
      ))}
    </>
  );
}
