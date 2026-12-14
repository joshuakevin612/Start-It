import { useEffect, useState } from "react";
import HowTo from "../../components/HowTo";
import Fold from "../../components/Fold";
import More from "../../components/More";
import Term from "../../components/Term";
import Tabs from "../../components/Tabs";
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

  const runs = (
    <>
      <form
        className="agent-form"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => devopsApi.setTestCommand(workspaceId, command)).then((ok) => ok && say("Saved. This is now the command StartIt uses to check your project."));
        }}
      >
        <label className="wide">
          Test command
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
          Run after every saved version
        </label>
      </div>
      {!data.is_repo && <p className="hint">To run automatically, save a first version on the Git page.</p>}

      {data.history.length === 0 ? (
        <p className="hint">No results yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Result</th>
              <th>When</th>
              <th>Started by</th>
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

    </>
  );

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
      <Tabs
        label="Tests"
        tabs={[
          { id: "runs", label: "Test runs", body: runs },
          {
            id: "review",
            label: "AI review",
            body: (
              <ReviewPanel
                workspaceId={workspaceId}
                reviews={reviews.data}
                refresh={reviews.reload}
                confirmLarge={async () => (await ask("This sends a copy of your recent changes to your AI company so it can review them. Passwords and keys are blanked out first. Continue?", { confirmLabel: "Send for review" })) !== null}
              />
            ),
          },
        ]}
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
        <td>{formatDuration(run.duration_ms)}</td>
        <td>
          <button aria-expanded={open} onClick={toggle}>
            {open ? "Hide output" : "Show output"}
          </button>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={5}>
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

  const one = (r: Review) => (
    <section key={r.id} className="dv-review">
      <p>{r.summary}</p>
      <div className="hint">{when(r.at)}</div>
      {r.findings.length === 0 && <p className="hint">Nothing to point out.</p>}
      {r.findings.map((f, i) => (
        <Fold key={i} className={`dv-finding ${f.severity}`} title={f.title} tag={<span className={`dv-badge sev-${f.severity}`}>{f.severity}</span>}>
          {f.detail && <p>{f.detail}</p>}
          {f.suggestion && <p className="hint">Fix: {f.suggestion}</p>}
          <div className="actions">
            <button onClick={() => void toTask(r, i)}>Turn this into a Board task</button>
            {f.file && (
              <button className="link" onClick={() => void openFile(f.file, f.line ?? undefined)} title="Open this file in the editor">
                {f.file}
                {f.line ? `:${f.line}` : ""}
              </button>
            )}
          </div>
        </Fold>
      ))}
    </section>
  );

  return (
    <>
      <p className="hint">The AI reads your changes and lists possible problems. Passwords and keys are blanked out. It can be wrong.</p>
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
      {reviews?.length === 0 && <p className="hint">No review yet.</p>}
      {reviews && reviews.length > 0 && one(reviews[0])}
      {reviews && reviews.length > 1 && <More label="Earlier reviews">{reviews.slice(1).map(one)}</More>}
    </>
  );
}
