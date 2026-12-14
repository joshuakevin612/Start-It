import CountUp from "../../components/CountUp";
import More from "../../components/More";
import Tabs from "../../components/Tabs";
import { useCallback, useEffect, useState } from "react";
import { launchpadApi, type BriefState, type PersonaReport, type Venture, type WarProgress, type WarReport } from "../../ipc/launchpad";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import { useStore } from "../../store";
import { RaiseRoom } from "./Growth";
import { Busy, List, ProviderNotice, Section, StaleBanner, useJob } from "./common";
import { PERSONAS, timeAgo } from "./lib";


function Persona({ blurb, r }: { blurb: string; r: PersonaReport }) {
  const lists = (
    [
      ["Strengths", r.strengths],
      ["Weaknesses", r.weaknesses],
      ["Risks", r.risks],
      ["Blind spots", r.blind_spots],
      ["Advice", r.recommendations],
      ["Pivots", r.pivots],
    ] as const
  ).filter(([, items]) => items.length);
  return (
    <div>
      <p>
        <span className="lp-score">{r.score}</span> {r.verdict}
      </p>
      <p className="hint">{blurb}</p>
      <Tabs label="Details" tabs={lists.map(([title, items]) => ({ id: title, label: title, body: <List items={items} /> }))} />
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
      <h2>Your three reviewers</h2>
      <HowTo
        id="warroom"
        what={
          <>
            This <Term k="warroom">review</Term> tests your idea. Three AI reviewers (a Skeptic, a Champion and an Operator) read your write-up separately, then a summary combines them into a <Term k="liftoff">Liftoff Score</Term> from 0 to 100.
          </>
        }
        steps={[
          "Make sure you have finished “Describe your idea”.",
          "Click “Review my idea” and wait a minute or two. If anything fails, nothing is saved, so you can just try again.",
          "Read the summary first (blind spots, risks, next actions), then each reviewer's view.",
          "Change your idea and review it again. The older reports stay in the history.",
        ]}
      />
      <StaleBanner items={brief?.stale ?? []} kind="war_room" what="report" />
      <ProviderNotice />
      <div className="actions lp-row">
        <button className="primary" disabled={job.busy || !canRun} onClick={() => void run()}>
          {report ? "Review it again" : "Review my idea"}
        </button>
        <Busy busy={job.busy} cancel={job.cancel} label="Three reviewers are reading… " />
        {!canRun && <span className="hint">Describe your idea first (step 1).</span>}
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
          <Section title="Your score" aside={<span className="hint">report from {timeAgo(report.at)}</span>}>
            <div className="lp-liftoff">
              <span className="lp-big"><CountUp to={report.liftoff_score} /></span>
              <span>/ 100</span>
            </div>
            <p className="hint">An AI opinion of what you wrote, not a measure of the market.</p>
          </Section>
          <Section title="Summary">
            <p>{report.synthesis.summary}</p>
            <Tabs
              label="Summary"
              tabs={(
                [
                  ["Next actions", report.synthesis.next_actions],
                  ["Top risks", report.synthesis.top_risks],
                  ["Blind spots", report.synthesis.critical_blind_spots],
                  ["Pivots", report.synthesis.pivot_recommendations],
                ] as const
              )
                .filter(([, items]) => items.length)
                .map(([title, items]) => ({ id: title, label: title, body: <List items={items} /> }))}
            />
          </Section>
          <More label="What each reviewer said">
            <Tabs label="Reviewers" tabs={PERSONAS.map((p) => ({ id: p.key, label: p.label, body: <Persona key={p.key} blurb={p.blurb} r={report[p.key]} /> }))} />
          </More>
                  </>
      )}

      {reports.length > 1 && (
        <More label="Earlier reviews">
        <Section title="Earlier reviews">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Score</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {reports.map((r) => (
                <tr key={r.id}>
                  <td>{timeAgo(r.at)}</td>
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
        </More>
      )}
      <More label="Prepare for investors">
        <RaiseRoom venture={venture} />
      </More>
    </>
  );
}
