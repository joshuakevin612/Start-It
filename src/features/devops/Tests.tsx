import { Check, X } from "lucide-react";
import { useEffect, useState } from "react";
import Fold from "../../components/Fold";
import HowTo from "../../components/HowTo";
import More from "../../components/More";
import { Segments } from "../../components/Tabs";
import { devopsApi, type Review, type ReviewScope } from "../../ipc/devops";
import { goTo } from "../../nav";
import { useStore } from "../../store";
import PageBar from "../journey/PageBar";
import { useAct, usePoll } from "./hooks";
import { ago, formatDuration, when } from "./lib";

const SCOPES: { id: ReviewScope; label: string }[] = [
  { id: "working", label: "Everything changed since the last saved version" },
  { id: "staged", label: "Only the files picked for the next version" },
  { id: "last_commit", label: "The last saved version" },
];
const SEVERITY = { high: "Fix this", medium: "Worth a look", low: "Small thing" } as const;

export default function Tests({ workspaceId }: { workspaceId: string }) {
  const [tab, setTab] = useState<"runs" | "review">("runs");
  return (
    <>
      <PageBar title="Checks">
        <Segments
          label="Checks"
          value={tab}
          onPick={setTab}
          items={[
            { id: "runs", label: "Does it work?" },
            { id: "review", label: "Ask the AI" },
          ]}
        />
        <HowTo
          id="tests"
          what="Makes sure your project still works after a change. StartIt also uses this check before it calls a helper’s task done."
          steps={[
            "Tell StartIt how to check your project. It is one short command; the Assistant or whoever built the project can tell you which.",
            "Press “Check now”. You get a pass or a problem, with what the check said.",
            "“Ask the AI” reads your latest changes and points out possible mistakes. It can be wrong.",
          ]}
        />
      </PageBar>
      {tab === "runs" ? <Runs workspaceId={workspaceId} /> : <Reviews workspaceId={workspaceId} />}
    </>
  );
}

function Runs({ workspaceId }: { workspaceId: string }) {
  const { say } = useStore();
  const { data, reload } = usePoll(() => devopsApi.tests(workspaceId), 1500);
  const act = useAct(reload);
  const [command, setCommand] = useState("");
  const saved = data?.verify_command;
  useEffect(() => {
    if (saved !== undefined) setCommand(saved);
  }, [saved]);
  // "Stop everything" ends a check from outside this page.
  useEffect(() => {
    const again = () => void reload().catch(() => {});
    window.addEventListener("startit:stopped", again);
    return () => window.removeEventListener("startit:stopped", again);
  }, [reload]);
  if (!data) return null;
  const { running } = data;
  const last = data.history[0];

  const setup = (
    <form
      className="field-stack"
      onSubmit={(e) => {
        e.preventDefault();
        void act(() => devopsApi.setTestCommand(workspaceId, command)).then((ok) => ok && say("Saved"));
      }}
    >
      <label>
        <span>Command that checks your project</span>
        <input placeholder="npm test" value={command} onChange={(e) => setCommand(e.target.value)} />
      </label>
      <button className={data.verify_command ? "" : "primary"} disabled={command.trim() === data.verify_command}>
        Save
      </button>
    </form>
  );

  return (
    <div className="split">
      <section className="panel check-now">
        {!data.verify_command ? (
          <>
            <h2>How should StartIt check your project?</h2>
            <p className="hint">Not sure? Ask the Assistant, or whoever built it. For many projects it is “npm test”.</p>
            {setup}
          </>
        ) : (
          <>
            <div className="check-state" role="status">
              {running ? <i className="think" aria-hidden="true" /> : last ? last.passed ? <Check className="ok" size={32} strokeWidth={1.6} aria-hidden="true" /> : <X className="warn" size={32} strokeWidth={1.6} aria-hidden="true" /> : null}
              <h2>{running ? "Checking…" : !last ? "Not checked yet" : last.passed ? "It works" : "Something is broken"}</h2>
              <p className="hint">{running ? `Started ${ago(running.started_at)}${running.trigger === "commit" ? ", because you saved a version" : ""}` : last ? `Checked ${ago(last.at)}` : ""}</p>
            </div>
            {running ? (
              <button onClick={() => void act(() => devopsApi.stopTests(workspaceId))}>Stop</button>
            ) : (
              <button className="primary" onClick={() => void act(() => devopsApi.runTests(workspaceId))}>
                Check now
              </button>
            )}
            <label className="switch-line">
              <input type="checkbox" role="switch" className="switch" checked={data.auto} disabled={!data.is_repo} onChange={(e) => void act(() => devopsApi.setAutoTests(workspaceId, e.target.checked))} />
              <span>Check each time I save a version</span>
            </label>
            {!data.is_repo && (
              <p className="hint">
                Save a first version to use this.{" "}
                <button className="link" onClick={() => goTo("git")}>
                  Go to Saved versions
                </button>
              </p>
            )}
            <More label="How it is checked">{setup}</More>
          </>
        )}
      </section>
      <section className="panel">
        {data.history.length === 0 ? (
          <div className="blank">
            <p>Results show up here</p>
          </div>
        ) : (
          <>
            <h2>Results</h2>
            {data.history.map((r) => (
              <Fold
                key={r.id}
                title={
                  <span className={`result ${r.passed ? "ok" : "warn"}`}>
                    {r.passed ? <Check size={16} strokeWidth={1.8} aria-hidden="true" /> : <X size={16} strokeWidth={1.8} aria-hidden="true" />}
                    {r.passed ? "Passed" : "Found a problem"}
                  </span>
                }
                tag={
                  <span className="quiet" title={when(r.at)}>
                    {ago(r.at)}
                  </span>
                }
              >
                <p className="hint">
                  Took {formatDuration(r.duration_ms)}. Started {r.trigger === "commit" ? "because you saved a version" : "by you"}.
                </p>
                <pre className="note output">{r.output || "The check printed nothing."}</pre>
              </Fold>
            ))}
          </>
        )}
      </section>
    </div>
  );
}

function Reviews({ workspaceId }: { workspaceId: string }) {
  const { fail, say, ask, openFile } = useStore();
  const { data: reviews, reload } = usePoll(() => devopsApi.reviews(workspaceId), null);
  const [scope, setScope] = useState<ReviewScope>("working");
  const [request, setRequest] = useState<string | null>(null);

  async function run() {
    if ((await ask("Your AI account gets a copy of these changes to read. StartIt blanks out passwords and keys first. Go ahead?", { confirmLabel: "Send to the AI" })) === null) return;
    const id = crypto.randomUUID();
    setRequest(id);
    try {
      await devopsApi.runReview(workspaceId, scope, id);
      await reload();
    } catch (e) {
      fail(e);
    } finally {
      setRequest(null);
    }
  }

  async function toTask(review: Review, index: number) {
    try {
      await devopsApi.findingToTask(workspaceId, review.id, index);
      say("Added to your to-do list");
    } catch (e) {
      fail(e);
    }
  }

  const one = (r: Review) => (
    <article key={r.id} className="ai-review">
      <p className="hint">{ago(r.at)}</p>
      <p>{r.summary}</p>
      {r.findings.length === 0 && <p className="hint">It found nothing to point out.</p>}
      {r.findings.map((f, i) => (
        <Fold key={i} title={f.title} tag={<span className="severity" data-level={f.severity}>{SEVERITY[f.severity]}</span>}>
          {f.detail && <p>{f.detail}</p>}
          {f.suggestion && <p className="hint">What to do: {f.suggestion}</p>}
          <div className="actions">
            <button onClick={() => void toTask(r, i)}>Add to my to-do list</button>
            {f.file && (
              <button className="plain" title={f.file} onClick={() => (void openFile(f.file, f.line ?? undefined), goTo("explorer"))}>
                Open the file
              </button>
            )}
          </div>
        </Fold>
      ))}
    </article>
  );

  return (
    <div className="split">
      <section className="panel field-stack top">
        <h2>Let the AI look for mistakes</h2>
        <label>
          <span>What should it read?</span>
          <select value={scope} disabled={!!request} onChange={(e) => setScope(e.target.value as ReviewScope)}>
            {SCOPES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        {request ? (
          <span className="lp-busy" role="status">
            <i className="think" aria-hidden="true" />
            Reading your changes
            <button onClick={() => void devopsApi.cancelRequest(request)}>Stop</button>
          </span>
        ) : (
          <button className="primary" onClick={() => void run()}>
            Look for mistakes
          </button>
        )}
      </section>
      <section className="panel">
        {!reviews ? null : reviews.length === 0 ? (
          <div className="blank">
            <p>What it finds shows up here</p>
          </div>
        ) : (
          <>
            {one(reviews[0])}
            {reviews.length > 1 && <More label="Earlier">{reviews.slice(1).map(one)}</More>}
          </>
        )}
      </section>
    </div>
  );
}
