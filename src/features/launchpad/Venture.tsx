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
import { useStore } from "../../store";
import { Busy, List, ProviderNotice, Section, useJob } from "./common";
import { fieldLabel, splitLines, staleMessage, timeAgo, TOPIC_LABELS } from "./lib";

const LONG = new Set(["problem", "solution", "differentiation", "market", "competitors", "feasibility", "risks", "goals", "target_customer", "revenue_model"]);

const blankBrief = (): Brief => ({ ...(Object.fromEntries(BRIEF_FIELDS.map((f) => [f, ""])) as Record<(typeof BRIEF_FIELDS)[number], string>), open_questions: [] });

export default function VenturePage({ venture }: { venture: Venture }) {
  const { fail, say } = useStore();
  const [state, setState] = useState<BriefState | null>(null);
  const [history, setHistory] = useState<BriefVersion[]>([]);
  const [turns, setTurns] = useState<SparkTurn[]>([]);
  const [draft, setDraft] = useState<Brief>(blankBrief());
  const [questions, setQuestions] = useState("");
  const [idea, setIdea] = useState("");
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
      say("Your brief (version 1) is written from your idea");
      await load();
    }
  }
  async function next() {
    const t = await job.run((rid) => launchpadApi.sparkNext(id, rid));
    if (t === null) say("Nothing important is missing from your brief right now");
    await load();
  }
  async function answer(decision: "accept" | "modify" | "reject") {
    if (!pending) return;
    const r = await job.run((rid) => launchpadApi.sparkAnswer(pending.id, decision, decision === "modify" ? own : null, rid));
    if (r) {
      setModifying(false);
      setOwn("");
      say(r.brief ? `Brief updated to version ${r.brief.version}` : decision === "reject" ? "Skipped that question. Your brief did not change." : "Answer recorded. Your brief did not change.");
      await load();
    }
  }
  async function save() {
    try {
      const r = await launchpadApi.saveBrief(id, { ...draft, open_questions: splitLines(questions) });
      say(r.changed ? `Saved as version ${r.version.version} of your brief` : "Nothing was different, so nothing was saved");
      await load();
    } catch (e) {
      fail(e);
    }
  }
  async function showDiff(v: BriefVersion) {
    if (v.version <= 1) return setDiff({ version: v.version, changes: [] });
    await launchpadApi.briefDiff(id, v.version - 1, v.version).then((changes) => setDiff({ version: v.version, changes }), fail);
  }

  return (
    <>
      <h2>{venture.name}</h2>
      <HowTo
        id="venture"
        what={
          <>
            Your idea, written down. A <Term k="spark">Spark Session</Term> is a friendly interview: you describe your idea, the AI asks questions, and it writes your <Term k="brief">founder brief</Term> from your answers. The brief is used by the War Room, the Cofounder and the landing page.
          </>
        }
        steps={[
          "Under “Spark Session”, describe your idea in a few sentences and click “Write my brief”.",
          "Then click “Ask me the next question”. For each question, click Accept to take the suggested answer, Change it to write your own, or Skip it.",
          "Read your brief further down. You can edit any box and click “Save my changes” (older versions are kept).",
          "When you are happy, go to War Room in the left bar to have your idea reviewed.",
        ]}
      />
      {state?.stale.map((s) => (
        <p key={s.kind} className="lp-banner" role="status">
          {staleMessage(s, s.kind === "war_room" ? "War Room report" : "landing page")}
        </p>
      ))}
      <ProviderNotice />

      <Section title="Spark Session" aside={latest && <span className="hint">brief v{latest.version}</span>}>
        {!latest ? (
          <>
            <p className="hint">
              Describe your idea in your own words. The AI turns only what you say into a brief and lists what is still unknown. Nothing is made up.
            </p>
            <textarea rows={5} value={idea} placeholder="For example: an invoicing app for independent plumbers, who hate paperwork…" onChange={(e) => setIdea(e.target.value)} />
            <div className="actions lp-row">
              <button className="primary" disabled={job.busy || idea.trim().length < 10} onClick={() => void start()}>
                Write my brief
              </button>
              <Busy busy={job.busy} cancel={job.cancel} label="Reading your idea… " />
            </div>
          </>
        ) : (
          <>
            <div className="lp-chips" aria-label="Topics your brief covers">
              {state?.topics.map((t) => (
                <span key={t.topic} className={`lp-chip ${t.covered ? "ok" : ""}`} title={t.covered ? "Your brief covers this" : `Still thin: ${t.missing.map(fieldLabel).join(", ")}`}>
                  {t.covered ? "✓ " : "○ "}
                  {TOPIC_LABELS[t.topic] ?? t.topic}
                </span>
              ))}
            </div>
            <p className="hint">A topic is ticked when its boxes in your brief are filled in. StartIt counts this itself; the AI does not decide it.</p>
            {pending ? (
              <div className="lp-card">
                <small className="hint">{TOPIC_LABELS[pending.topic] ?? pending.topic} · asked by the AI ({pending.model})</small>
                <p className="lp-q">{pending.question}</p>
                {pending.suggestion && (
                  <p>
                    <strong>Suggested answer</strong> <span className="hint">(the AI's guess, not a fact until you accept it)</span>
                    <br />
                    {pending.suggestion}
                  </p>
                )}
                {modifying && <textarea rows={3} value={own} placeholder="Write your own answer" onChange={(e) => setOwn(e.target.value)} />}
                <div className="actions lp-row">
                  {!modifying ? (
                    <>
                      <button className="primary" disabled={job.busy || !pending.suggestion} onClick={() => void answer("accept")}>
                        Accept this answer
                      </button>
                      <button disabled={job.busy} onClick={() => { setModifying(true); setOwn(pending.suggestion); }}>
                        Change it
                      </button>
                      <button disabled={job.busy} onClick={() => void answer("reject")}>
                        Skip this question
                      </button>
                    </>
                  ) : (
                    <>
                      <button className="primary" disabled={job.busy || !own.trim()} onClick={() => void answer("modify")}>
                        Save my answer
                      </button>
                      <button disabled={job.busy} onClick={() => setModifying(false)}>
                        Go back
                      </button>
                    </>
                  )}
                  <Busy busy={job.busy} cancel={job.cancel} label="Updating the brief… " />
                </div>
              </div>
            ) : (
              <div className="actions lp-row">
                <button className="primary" disabled={job.busy} onClick={() => void next()}>
                  Ask me the next question
                </button>
                <Busy busy={job.busy} cancel={job.cancel} label="Thinking of a question… " />
              </div>
            )}
          </>
        )}
      </Section>

      <Section title="Founder brief" aside={<span className="hint">{latest ? `v${latest.version}: ${latest.reason}` : "no brief yet"}</span>}>
        <p className="hint">This is the one place everything else is built from: the War Room, Cofounder and landing page all read it. You can edit any box. Saving keeps the old version, so nothing is lost.</p>
        <div className="lp-form">
          {BRIEF_FIELDS.map((f) => (
            <label key={f} className={LONG.has(f) ? "wide" : undefined}>
              {fieldLabel(f)}
              {LONG.has(f) ? (
                <textarea rows={3} value={draft[f]} onChange={(e) => setDraft({ ...draft, [f]: e.target.value })} />
              ) : (
                <input value={draft[f]} onChange={(e) => setDraft({ ...draft, [f]: e.target.value })} />
              )}
            </label>
          ))}
          <label className="wide">
            Things you still need to find out (one per line)
            <textarea rows={3} value={questions} onChange={(e) => setQuestions(e.target.value)} />
          </label>
        </div>
        <div className="actions lp-row">
          <button className="primary" disabled={!dirty} onClick={() => void save()}>
            Save my changes
          </button>
          <button disabled={!dirty} onClick={() => void load()}>
            Undo my edits
          </button>
        </div>
      </Section>

      <Section title="Earlier versions of your brief">
        {history.length === 0 ? (
          <p className="hint">No brief yet. Describe your idea in the Spark Session above to create the first version.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Version</th>
                <th>When</th>
                <th>Why it changed</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {history.map((v) => (
                <tr key={v.version}>
                  <td>v{v.version}</td>
                  <td>{timeAgo(v.at)}</td>
                  <td>{v.reason}</td>
                  <td>
                    <button onClick={() => void showDiff(v)}>Show what changed</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {diff && (
          <div className="lp-card">
            <strong>Changes in v{diff.version}</strong>
            {diff.changes.length === 0 ? (
              <p className="hint">{diff.version <= 1 ? "This is the first version." : "No box was different."}</p>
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
      </Section>

      <Section title="Your answers so far">
        <List
          items={turns
            .filter((t) => t.decision !== "pending")
            .map((t) => `[${TOPIC_LABELS[t.topic] ?? t.topic}] ${t.question} → ${t.decision}${t.answer ? `: ${t.answer}` : ""}`)}
          empty="No question has been answered yet."
        />
      </Section>
    </>
  );
}
