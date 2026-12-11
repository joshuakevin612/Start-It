import { useCallback, useEffect, useState } from "react";
import { launchpadApi, type BriefState, type PersonaReport, type Venture, type WarProgress, type WarReport } from "../../ipc/launchpad";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import { useStore } from "../../store";
import { Busy, List, ProviderNotice, Section, StaleBanner, useJob } from "./common";
import { PERSONAS, timeAgo } from "./lib";

const FORMULA =
  "The Liftoff Score is the average of the three reviewers' scores. It is the AI's opinion of what you wrote down, not a measurement of the real market.";

function Persona({ label, blurb, r, model }: { label: string; blurb: string; r: PersonaReport; model: string }) {
  return (
    <div className="lp-card">
      <div className="lp-section-head">
        <h3>{label}</h3>
        <span className="lp-score">{r.score}</span>
      </div>
      <small className="hint">
        {blurb} · {model}
      </small>
      <p>{r.verdict}</p>
      {(
        [
          ["Strengths", r.strengths],
          ["Weaknesses", r.weaknesses],
          ["Risks", r.risks],
          ["Blind spots", r.blind_spots],
          ["Recommendations", r.recommendations],
          ["Pivots", r.pivots],
        ] as const
      ).map(([title, items]) =>
        items.length ? (
          <div key={title}>
            <h4 className="lp-h4">{title}</h4>
            <List items={items} />
          </div>
        ) : null,
      )}
    </div>
  );
}

export default function WarRoom({ venture }: { venture: Venture }) {
  const fail = useStore((s) => s.fail);
  const [brief, setBrief] = useState<BriefState | null>(null);
  const [reports, setReports] = useState<WarReport[]>([]);
  const [shown, setShown] = useState<number | null>(null);
  const [progress, setProgress] = useState<WarProgress[]>([]);
  const job = useJob();
  const id = venture.id;

  const load = useCallback(async () => {
    try {
      const [b, r] = await Promise.all([launchpadApi.brief(id), launchpadApi.warRoomReports(id)]);
      setBrief(b);
      setReports(r);
    } catch (e) {
      fail(e);
    }
  }, [id, fail]);
  useEffect(() => void load(), [load]);

  async function run() {
    setProgress([]);
    const r = await job.run((rid) => launchpadApi.warRoomRun(id, rid, (e) => setProgress((p) => [...p, e])));
    if (r) setShown(r.id);
    await load();
  }

  const report = reports.find((r) => r.id === shown) ?? reports[0] ?? null;
  const personaDone = (name: string) => progress.find((p) => p.type === "persona" && p.persona === name);
  const synthesizing = progress.some((p) => p.type === "synthesizing");
  const canRun = !!brief?.latest;

  return (
    <>
      <h2>War Room</h2>
      <HowTo
        id="warroom"
        what={
          <>
            The <Term k="warroom">War Room</Term> tests your idea. Three AI reviewers (a Skeptic, a Champion and an Operator) read your brief separately, then a summary combines them into a <Term k="liftoff">Liftoff Score</Term> from 0 to 100.
          </>
        }
        steps={[
          "Make sure you have written your brief on the Venture page.",
          "Click “Run the War Room” and wait a minute or two. If anything fails, nothing is saved, so you can just try again.",
          "Read the summary first (blind spots, risks, next actions), then each reviewer's view.",
          "Change your brief and run it again. The older reports stay in the history.",
        ]}
      />
      <p className="hint">Three independent reviewers read your brief at the same time, then a summary combines them.</p>
      <StaleBanner items={brief?.stale ?? []} kind="war_room" what="report" />
      <ProviderNotice />
      <div className="actions lp-row">
        <button className="primary" disabled={job.busy || !canRun} onClick={() => void run()}>
          {report ? "Run a new War Room" : "Run the War Room"}
        </button>
        <Busy busy={job.busy} cancel={job.cancel} label="Three reviewers are reading… " />
        {!canRun && <span className="hint">You need a brief first: open Venture in the left bar and describe your idea.</span>}
      </div>
      {job.busy && (
        <ul className="lp-list">
          {PERSONAS.map((p) => {
            const done = personaDone(p.label);
            return (
              <li key={p.key}>
                {p.label}: {done && done.type === "persona" ? `finished, score ${done.score}` : "thinking…"}
              </li>
            );
          })}
          <li>Summary: {synthesizing ? "writing…" : "waiting for the three reviews"}</li>
        </ul>
      )}

      {report && (
        <>
          <Section title="Liftoff Score" aside={<span className="hint">report from {timeAgo(report.at)} · brief v{report.brief_version}</span>}>
            <div className="lp-liftoff">
              <span className="lp-big">{report.liftoff_score}</span>
              <span>/ 100</span>
            </div>
            <p className="hint">
              {report.skeptic.score} Skeptic + {report.champion.score} Champion + {report.operator.score} Operator, divided by 3 and rounded. {FORMULA}
            </p>
          </Section>
          <Section title="Summary of all three reviews">
            <p>{report.synthesis.summary}</p>
            {(
              [
                ["Critical blind spots", report.synthesis.critical_blind_spots],
                ["Top risks", report.synthesis.top_risks],
                ["Pivot recommendations", report.synthesis.pivot_recommendations],
                ["Next actions", report.synthesis.next_actions],
              ] as const
            ).map(([t, items]) =>
              items.length ? (
                <div key={t}>
                  <h4 className="lp-h4">{t}</h4>
                  <List items={items} />
                </div>
              ) : null,
            )}
            <small className="hint">Written by {report.models.synthesis}</small>
          </Section>
          <div className="lp-grid">
            {PERSONAS.map((p) => (
              <Persona key={p.key} label={p.label} blurb={p.blurb} r={report[p.key]} model={report.models[p.key]} />
            ))}
          </div>
        </>
      )}

      {reports.length > 1 && (
        <Section title="Earlier reports">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Brief</th>
                <th>Liftoff</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {reports.map((r) => (
                <tr key={r.id}>
                  <td>{timeAgo(r.at)}</td>
                  <td>v{r.brief_version}</td>
                  <td>{r.liftoff_score}</td>
                  <td>
                    <button disabled={r.id === report?.id} onClick={() => setShown(r.id)}>
                      {r.id === report?.id ? "Showing" : "Show this report"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
    </>
  );
}
