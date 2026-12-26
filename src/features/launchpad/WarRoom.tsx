import type { CSSProperties } from "react";
import CountUp from "../../components/CountUp";
import More from "../../components/More";
import Tabs from "../../components/Tabs";
import Tick from "../../components/Tick";
import { useCallback, useEffect, useState } from "react";
import { launchpadApi, type BriefState, type PersonaReport, type Venture, type WarProgress, type WarReport } from "../../ipc/launchpad";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import { goTo } from "../../nav";
import { useStore } from "../../store";
import PageBar from "../journey/PageBar";
import { RaiseRoom } from "./Growth";
import { Busy, List, ProviderNotice, StaleBanner, useJob } from "./common";
import { PERSONAS, timeAgo, verdict } from "./lib";

const lists = (pairs: readonly (readonly [string, string[]])[]) =>
  pairs.filter(([, items]) => items.length).map(([title, items]) => ({ id: title, label: title, body: <List items={items} /> }));

const Bar = ({ score }: { score: number }) => <i className="bar" style={{ "--v": score / 100 } as CSSProperties} aria-hidden="true" />;

function Reviewer({ label, r }: { label: string; r: PersonaReport }) {
  return (
    <article className="panel reviewer">
      <header>
        <h2>{label}</h2>
        <span>{r.score}</span>
      </header>
      <Bar score={r.score} />
      <p className="reviewer-say">{r.verdict}</p>
      <Tabs
        label={`${label} details`}
        tabs={lists([
          ["Against", [...r.risks, ...r.weaknesses, ...r.blind_spots]],
          ["For", r.strengths],
          ["Advice", [...r.recommendations, ...r.pivots]],
        ])}
      />
    </article>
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
  const personaDone = (key: string) => progress.find((p) => p.type === "persona" && p.persona.toLowerCase() === key);
  const synthesizing = progress.some((p) => p.type === "synthesizing");
  const canRun = !!brief?.latest;

  const help = (
    <HowTo
      id="warroom"
      what={
        <>
          Three AI reviewers read your write-up separately. Their <Term k="liftoff">scores</Term> are averaged into one, from 0 to 100. It is an opinion, not a measure of the market.
        </>
      }
      steps={["Click “Review my idea” and wait a minute or two.", "Start with “What to do next”, then read each reviewer.", "Change your idea and review it again. Older reviews are kept."]}
    />
  );

  const investors = (
    <More label="Papers for investors">
      <RaiseRoom venture={venture} />
    </More>
  );

  if (!brief) return <PageBar title="Review" view="warroom" />;

  if (job.busy)
    return (
      <>
        <PageBar title="Review" view="warroom">
          <Busy busy cancel={job.cancel} label={synthesizing ? "Writing the summary" : "Reading your idea"} />
        </PageBar>
        <div className="reviewing">
          {PERSONAS.map((p) => {
            const done = personaDone(p.key);
            const score = done?.type === "persona" ? done.score : null;
            return (
              <section key={p.key} className="panel" data-done={score !== null}>
                <h2>{p.label}</h2>
                <p className="hint">{p.blurb}</p>
                {score === null && (
                  <div className="ghost-lines" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </div>
                )}
                <span className="score-l">{score === null ? <i className="think" aria-label="Thinking" /> : <CountUp to={score} />}</span>
                {score !== null && <Tick />}
              </section>
            );
          })}
        </div>
      </>
    );

  if (!report)
    return (
      <>
        <PageBar title="Review" view="warroom">
          {help}
        </PageBar>
        <div className="reviewing">
          {PERSONAS.map((p) => (
            <section key={p.key} className="panel">
              <h2>{p.label}</h2>
              <p className="hint">{p.blurb}</p>
            </section>
          ))}
        </div>
        <div className="panel dock">
          <ProviderNotice />
          {canRun ? (
            <button className="primary" onClick={() => void run()}>
              Review my idea
            </button>
          ) : (
            <>
              <span>They need your write-up first.</span>
              <button className="primary" onClick={() => goTo("venture")}>
                Go to Idea
              </button>
            </>
          )}
        </div>
        {canRun && <div className="panel extras">{investors}</div>}
      </>
    );

  return (
    <>
      <PageBar title="Review" view="warroom">
        {help}
      </PageBar>
      <StaleBanner items={brief.stale} kind="war_room" what="review" />
      <ProviderNotice />
      <div className="review">
        <section className="panel score">
          <span className="score-xl lp-big">
            <CountUp to={report.liftoff_score} />
          </span>
          <div>
            <h2>{verdict(report.liftoff_score)}</h2>
            <p className="hint">AI opinion · {timeAgo(report.at)}</p>
          </div>
          <button disabled={!canRun} onClick={() => void run()}>
            Review again
          </button>
        </section>
        <section className="panel">
          <p className="review-say">{report.synthesis.summary}</p>
          <Tabs
            label="Summary"
            tabs={lists([
              ["What to do next", report.synthesis.next_actions],
              ["Top risks", report.synthesis.top_risks],
              ["What you may have missed", report.synthesis.critical_blind_spots],
              ["Other directions", report.synthesis.pivot_recommendations],
            ])}
          />
        </section>
      </div>
      <div className="three">
        {PERSONAS.map((p) => (
          <Reviewer key={`${report.id}-${p.key}`} label={p.label} r={report[p.key]} />
        ))}
      </div>
      <div className="panel extras">
        {reports.length > 1 && (
          <More label="Earlier reviews">
            <ul className="rows">
              {reports.map((r) => (
                <li key={r.id}>
                  <span>{r.liftoff_score}</span>
                  <span className="quiet">{timeAgo(r.at)}</span>
                  <button className="plain" disabled={r.id === report.id} onClick={() => setShown(r.id)}>
                    {r.id === report.id ? "Showing" : "Show"}
                  </button>
                </li>
              ))}
            </ul>
          </More>
        )}
        {investors}
      </div>
    </>
  );
}
