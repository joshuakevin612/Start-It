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
      say("Brief v1 created from your idea");
      await load();
    }
  }
  async function next() {
    const t = await job.run((rid) => launchpadApi.sparkNext(id, rid));
    if (t === null) say("Nothing important is missing from the brief right now");
    await load();
  }
  async function answer(decision: "accept" | "modify" | "reject") {
    if (!pending) return;
    const r = await job.run((rid) => launchpadApi.sparkAnswer(pending.id, decision, decision === "modify" ? own : null, rid));
    if (r) {
      setModifying(false);
      setOwn("");
      say(r.brief ? `Brief updated to v${r.brief.version}` : decision === "reject" ? "Question rejected; brief unchanged" : "Answer recorded; the brief did not change");
      await load();
    }
  }
  async function save() {
    try {
      const r = await launchpadApi.saveBrief(id, { ...draft, open_questions: splitLines(questions) });
      say(r.changed ? `Saved as brief v${r.version.version}` : "Nothing changed");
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
              Describe the idea in your own words. The model turns only what you say into a structured brief and lists what is still unknown. Nothing is invented.
            </p>
            <textarea rows={5} value={idea} placeholder="For example: an invoicing app for independent plumbers…" onChange={(e) => setIdea(e.target.value)} />
            <div className="actions lp-row">
              <button className="primary" disabled={job.busy || idea.trim().length < 10} onClick={() => void start()}>
                Build my brief
              </button>
              <Busy busy={job.busy} cancel={job.cancel} label="Reading your idea… " />
            </div>
          </>
        ) : (
          <>
            <div className="lp-chips" aria-label="Topics covered">
              {state?.topics.map((t) => (
                <span key={t.topic} className={`lp-chip ${t.covered ? "ok" : ""}`} title={t.covered ? "Covered in the brief" : `Thin: ${t.missing.map(fieldLabel).join(", ")}`}>
                  {t.covered ? "✓ " : "○ "}
                  {TOPIC_LABELS[t.topic] ?? t.topic}
                </span>
              ))}
            </div>
            <p className="hint">A topic counts as covered when its brief fields are filled in. This is computed from the brief, not by the model.</p>
            {pending ? (
              <div className="lp-card">
                <small className="hint">{TOPIC_LABELS[pending.topic] ?? pending.topic} · asked by {pending.model}</small>
                <p className="lp-q">{pending.question}</p>
                {pending.suggestion && (
                  <p>
                    <strong>Suggested answer</strong> <span className="hint">(a model guess, not a fact until you accept it)</span>
                    <br />
                    {pending.suggestion}
                  </p>
                )}
                {modifying && <textarea rows={3} value={own} placeholder="Your answer" onChange={(e) => setOwn(e.target.value)} />}
                <div className="actions lp-row">
                  {!modifying ? (
                    <>
                      <button className="primary" disabled={job.busy || !pending.suggestion} onClick={() => void answer("accept")}>
                        Accept
                      </button>
                      <button disabled={job.busy} onClick={() => { setModifying(true); setOwn(pending.suggestion); }}>
                        Modify
                      </button>
                      <button disabled={job.busy} onClick={() => void answer("reject")}>
                        Reject
                      </button>
                    </>
                  ) : (
                    <>
                      <button className="primary" disabled={job.busy || !own.trim()} onClick={() => void answer("modify")}>
                        Save my answer
                      </button>
                      <button disabled={job.busy} onClick={() => setModifying(false)}>
                        Back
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
        <p className="hint">This is the single source of truth for the War Room, Cofounder and landing page. Saving an edit creates a new version.</p>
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
            Open questions (one per line)
            <textarea rows={3} value={questions} onChange={(e) => setQuestions(e.target.value)} />
          </label>
        </div>
        <div className="actions lp-row">
          <button className="primary" disabled={!dirty} onClick={() => void save()}>
            Save as new version
          </button>
          <button disabled={!dirty} onClick={() => void load()}>
            Discard changes
          </button>
        </div>
      </Section>

      <Section title="Version history">
        {history.length === 0 ? (
          <p className="hint">No versions yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Version</th>
                <th>When</th>
                <th>Reason</th>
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
                    <button onClick={() => void showDiff(v)}>What changed</button>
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
              <p className="hint">{diff.version <= 1 ? "First version." : "No field changes."}</p>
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

      <Section title="Interview decisions">
        <List
          items={turns
            .filter((t) => t.decision !== "pending")
            .map((t) => `[${TOPIC_LABELS[t.topic] ?? t.topic}] ${t.question} → ${t.decision}${t.answer ? `: ${t.answer}` : ""}`)}
          empty="No questions answered yet."
        />
      </Section>
    </>
  );
}
