import More from "../../components/More";
import { useCallback, useEffect, useState } from "react";
import {
  BRIEF_FIELDS,
  launchpadApi,
  type Brief,
  type BriefState,
  type BriefVersion,
  type FieldChange,
  type SparkTurn,
  type Venture,
} from "../../ipc/launchpad";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import Tick from "../../components/Tick";
import { useStore } from "../../store";
import PageBar from "../journey/PageBar";
import { Busy, List, ProviderNotice, StaleBanner, useJob } from "./common";
import { fieldLabel, ideaDraft, saveIdeaDraft, splitLines, timeAgo, TOPIC_LABELS } from "./lib";

const blankBrief = (): Brief => ({ ...(Object.fromEntries(BRIEF_FIELDS.map((f) => [f, ""])) as Record<(typeof BRIEF_FIELDS)[number], string>), open_questions: [] });

const ANSWERED: Record<string, string> = { accepted: "You accepted the AI’s guess", modified: "Your answer", rejected: "Skipped" };

export default function VenturePage({ venture }: { venture: Venture }) {
  const { fail, say } = useStore();
  const [state, setState] = useState<BriefState | null>(null);
  const [history, setHistory] = useState<BriefVersion[]>([]);
  const [turns, setTurns] = useState<SparkTurn[]>([]);
  const [draft, setDraft] = useState<Brief>(blankBrief());
  const [questions, setQuestions] = useState("");
  const [idea, setIdea] = useState(() => ideaDraft(venture.id));
  const [own, setOwn] = useState("");
  const [modifying, setModifying] = useState(false);
  const [diff, setDiff] = useState<{ version: number; changes: FieldChange[] } | null>(null);
  const job = useJob();
  const id = venture.id;

  const load = useCallback(async () => {
    try {
      const [s, h, t] = await Promise.all([launchpadApi.brief(id), launchpadApi.briefHistory(id), launchpadApi.sparkTurns(id)]);
      setState(s);
      setHistory(h);
      setTurns(t);
      const b = s.latest?.brief ?? blankBrief();
      setDraft(b);
      setQuestions(b.open_questions.join("\n"));
    } catch (e) {
      fail(e);
    }
  }, [id, fail]);
  useEffect(() => void load(), [load]);

  const latest = state?.latest ?? null;
  const pending = turns.find((t) => t.decision === "pending") ?? null;
  const dirty =
    !!state &&
    (BRIEF_FIELDS.some((f) => draft[f] !== (latest?.brief[f] ?? "")) ||
      splitLines(questions).join("\n") !== (latest?.brief.open_questions ?? []).join("\n"));

  async function start() {
    const v = await job.run((rid) => launchpadApi.sparkStart(id, rid, idea));
    if (v) {
      setIdea("");
      saveIdeaDraft(id, "");
      say("Your idea is written up");
      await load();
    }
  }
  async function next() {
    const t = await job.run((rid) => launchpadApi.sparkNext(id, rid));
    if (t === null) say("Nothing important is missing right now");
    await load();
  }
  async function answer(decision: "accept" | "modify" | "reject") {
    if (!pending) return;
    const r = await job.run((rid) => launchpadApi.sparkAnswer(pending.id, decision, decision === "modify" ? own : null, rid));
    if (r) {
      setModifying(false);
      setOwn("");
      say(r.brief ? `Added to your write-up` : decision === "reject" ? "Skipped" : "Answer saved");
      await load();
    }
  }
  async function save() {
    try {
      const r = await launchpadApi.saveBrief(id, { ...draft, open_questions: splitLines(questions) });
      say(r.changed ? "Saved" : "Nothing was different, so nothing was saved");
      await load();
    } catch (e) {
      fail(e);
    }
  }
  /** Typed text is kept, so a visit to another page never loses it. */
  const typeIdea = (text: string) => (setIdea(text), saveIdeaDraft(id, text));
  async function showDiff(v: BriefVersion) {
    if (v.version <= 1) return setDiff({ version: v.version, changes: [] });
    await launchpadApi.briefDiff(id, v.version - 1, v.version).then((changes) => setDiff({ version: v.version, changes }), fail);
  }

  if (!state) return <PageBar title="Idea" view="venture" />;
  return (
    <>
      <PageBar title="Idea" view="venture">
        <HowTo
          id="venture"
          what={
            <>
              Your idea, written down. You describe it, the AI asks questions, and it keeps a <Term k="brief">write-up</Term> from your answers. Everything later is built from it.
            </>
          }
          steps={["Describe your idea and click “Write it up”.", "Click “Ask me a question”, then accept, change or skip the suggested answer.", "Edit the write-up directly whenever you like. Older versions are kept."]}
        />
      </PageBar>
      <div className="split">
        <section className="panel ask">
          <ProviderNotice />
          <StaleBanner items={state.stale} kind={state.stale[0]?.kind ?? "war_room"} what={state.stale[0]?.kind === "landing" ? "website" : "review"} />
          {!latest ? (
            <>
              <h2>Tell us about it</h2>
              <textarea className="ask-idea" rows={8} value={idea} placeholder="An invoicing app for plumbers who hate paperwork…" onChange={(e) => typeIdea(e.target.value)} />
              <div className="actions">
                <button className="primary" disabled={job.busy || idea.trim().length < 10} onClick={() => void start()}>
                  Write it up
                </button>
                <Busy busy={job.busy} cancel={job.cancel} label="Writing" />
              </div>
            </>
          ) : pending ? (
            <div className="ask-card" key={pending.id}>
              <span className="quiet">{TOPIC_LABELS[pending.topic] ?? pending.topic}</span>
              <h2>{pending.question}</h2>
              {modifying ? (
                <textarea autoFocus rows={4} value={own} placeholder="Write your own answer" onChange={(e) => setOwn(e.target.value)} />
              ) : (
                pending.suggestion && (
                  <p className="ask-guess">
                    <small>The AI’s guess</small>
                    {pending.suggestion}
                  </p>
                )
              )}
              <div className="actions">
                {!modifying ? (
                  <>
                    <button className="primary" disabled={job.busy || !pending.suggestion} onClick={() => void answer("accept")}>
                      Accept
                    </button>
                    <button disabled={job.busy} onClick={() => { setModifying(true); setOwn(pending.suggestion); }}>
                      Change it
                    </button>
                    <button className="plain" disabled={job.busy} onClick={() => void answer("reject")}>
                      Skip
                    </button>
                  </>
                ) : (
                  <>
                    <button className="primary" disabled={job.busy || !own.trim()} onClick={() => void answer("modify")}>
                      Save my answer
                    </button>
                    <button className="plain" disabled={job.busy} onClick={() => setModifying(false)}>
                      Go back
                    </button>
                  </>
                )}
                <Busy busy={job.busy} cancel={job.cancel} label="Updating" />
              </div>
            </div>
          ) : (
            <>
              <h2>Fill the gaps</h2>
              <div className="actions">
                <button className="primary" disabled={job.busy} onClick={() => void next()}>
                  Ask me a question
                </button>
                <Busy busy={job.busy} cancel={job.cancel} label="Thinking" />
              </div>
            </>
          )}
          {latest && (
            <ul className="topics" aria-label="Topics covered">
              {state.topics.map((t) => (
                <li key={t.topic} data-done={t.covered}>
                  {TOPIC_LABELS[t.topic] ?? t.topic}
                  {t.covered && <Tick />}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={`panel doc${job.busy ? " is-writing" : ""}`}>
          <header className="panel-head">
            <h2>Your write-up</h2>
            <span className="quiet">{latest ? `Version ${latest.version}` : "Empty"}</span>
          </header>
          <div className="lp-form">
            {BRIEF_FIELDS.map((f) => (
              <label key={f} data-field={f}>
                <span>{fieldLabel(f)}</span>
                <textarea rows={1} value={draft[f]} placeholder="Not known yet" onChange={(e) => setDraft({ ...draft, [f]: e.target.value })} />
              </label>
            ))}
            <label data-field="open_questions">
              <span>Still to find out</span>
              <textarea rows={1} value={questions} placeholder="One per line" onChange={(e) => setQuestions(e.target.value)} />
            </label>
          </div>
          <More label="History">
            {history.length > 0 && (
              <ul className="rows">
                {history.map((v) => (
                  <li key={v.version}>
                    <span>
                      {v.version}. {v.reason}
                    </span>
                    <span className="quiet">{timeAgo(v.at)}</span>
                    <button className="plain" onClick={() => void showDiff(v)}>Show what changed</button>
                  </li>
                ))}
              </ul>
            )}
            {diff && (
              <div className="lp-card">
                <h3>Version {diff.version}</h3>
                {diff.changes.length === 0 ? (
                  <p className="hint">{diff.version <= 1 ? "The first version." : "Nothing was different."}</p>
                ) : (
                  diff.changes.map((c) => (
                    <div key={c.field} className="lp-diff">
                      <small>{fieldLabel(c.field)}</small>
                      <p className="lp-old">{c.from || "(empty)"}</p>
                      <p className="lp-new">{c.to || "(empty)"}</p>
                    </div>
                  ))
                )}
              </div>
            )}
            <h3>Your answers</h3>
            <List
              items={turns.filter((t) => t.decision !== "pending").map((t) => `${t.question} → ${ANSWERED[t.decision] ?? t.decision}${t.answer ? `: ${t.answer}` : ""}`)}
              empty="No question answered yet."
            />
          </More>
          {dirty && (
            <div className="save-bar">
              <span>Not saved</span>
              <button className="plain" onClick={() => void load()}>
                Undo
              </button>
              <button className="primary" onClick={() => void save()}>
                Save
              </button>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
