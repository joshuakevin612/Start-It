import { ArrowRight, ChevronRight } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import CountUp from "../../components/CountUp";
import Tick from "../../components/Tick";
import { launchpadApi, type Lead, type WarReport } from "../../ipc/launchpad";
import { currentStep, journey } from "../../lib/journey";
import { goTo } from "../../nav";
import { useStore } from "../../store";
import { PERSONAS, saveIdeaDraft, timeAgo, verdict } from "../launchpad/lib";
import SitePreview, { loadSite, useSites } from "../launchpad/SitePreview";
import { useLaunchpad, useSelected } from "../launchpad/state";
import PageBar from "./PageBar";
import { useJourneyFacts } from "./useJourney";

type Overview = { oneLiner: string; report: WarReport | null; people: Lead[]; waiting: { text: string; view: string }[] };

/** The very first screen: one box. */
function FirstIdea() {
  const { fail } = useStore();
  const { load, select } = useLaunchpad();
  const [idea, setIdea] = useState("");
  const [name, setName] = useState("");
  async function begin(e: FormEvent) {
    e.preventDefault();
    try {
      const v = await launchpadApi.createVenture(name, null);
      saveIdeaDraft(v.id, idea);
      await load();
      select(v.id);
      goTo(useJourneyFacts.getState().facts.hasKey === false ? "keys" : "venture");
    } catch (err) {
      fail(err);
    }
  }
  return (
    <form className="panel first" onSubmit={(e) => void begin(e)}>
      <label>
        <span className="first-q">What’s your idea?</span>
        <textarea autoFocus rows={5} value={idea} placeholder="An invoicing app for plumbers who hate paperwork…" onChange={(e) => setIdea(e.target.value)} />
      </label>
      <div className="first-row">
        <input aria-label="Working name" value={name} placeholder="Working name" onChange={(e) => setName(e.target.value)} />
        <button className="primary" disabled={!name.trim() || idea.trim().length < 10}>
          Start
          <ArrowRight size={16} strokeWidth={1.6} aria-hidden="true" />
        </button>
      </div>
    </form>
  );
}

export default function Home() {
  const facts = useJourneyFacts((s) => s.facts);
  const steps = journey(facts);
  const current = currentStep(steps);
  const done = steps.filter((s) => s.done === true).length;
  const idea = useSelected();
  const loaded = useLaunchpad((s) => s.loaded);
  const id = idea?.id;
  const site = useSites((s) => (id ? s.sites[id] : undefined));
  const [seen, setSeen] = useState<Overview | null>(null);

  useEffect(() => {
    setSeen(null);
    if (!id) return;
    let live = true;
    void loadSite(id).catch(() => {});
    // Each part is read on its own, so one that fails does not empty the others.
    void Promise.all([
      launchpadApi.brief(id).catch(() => null),
      launchpadApi.warRoomReports(id).catch(() => []),
      launchpadApi.leads(id).catch(() => []),
      launchpadApi.waiting(id).catch(() => []),
    ]).then(([b, reports, people, waiting]) => live && setSeen({ oneLiner: b?.latest?.brief.one_liner ?? "", report: reports[0] ?? null, people, waiting }));
    return () => {
      live = false;
    };
  }, [id, facts.hasBrief, facts.tested, facts.published, facts.people, facts.contacted]);

  if (loaded && !idea)
    return (
      <div className="page start">
        <PageBar title="New idea" />
        <FirstIdea />
      </div>
    );

  const report = seen?.report;
  const next =
    facts.hasKey === false
      ? { label: "First", title: "Connect an AI account", text: "It writes and reviews for you. About five minutes.", action: "Connect", view: "keys" }
      : current
        ? current.id === "page" && facts.hasPage
          ? { label: "Step 3", title: "Publish your website", text: "It is written. Publish it to get a link you can send.", action: "Open", view: "landing" }
          : { label: `Step ${current.number}`, title: current.title, text: current.todo, action: "Open", view: current.view }
        : done === steps.length
          ? { label: "All five done", title: "Keep going, or change it?", text: `${facts.people} signed up. You have talked to ${facts.contacted}.`, action: "See your people", view: "leads" }
          : null;

  return (
    <div className="page start">
      <PageBar title={idea?.name ?? ""} note={seen?.oneLiner}>
        <span className="quiet" role="status">
          {done} of {steps.length} steps done
        </span>
      </PageBar>

      <ol className="path">
        {steps.map((s) => (
          <li key={s.id} data-step={s.id} data-done={String(s.done)} className={current?.id === s.id ? "next" : ""}>
            <button onClick={() => goTo(s.view)}>
              <span>{s.short}</span>
              {s.done ? <Tick /> : <span className="path-n">{s.number}</span>}
            </button>
          </li>
        ))}
      </ol>

      <div className="home">
        <button className="panel home-site" aria-label="Open your website" onClick={() => goTo("landing")}>
          {site ? (
            <SitePreview html={site.html} inert />
          ) : (
            <span className="site site-empty">{site === null && "Your website will show here"}</span>
          )}
          <span className="home-foot">
            <b>Website</b>
            <span className="quiet">{site ? (site.page.live_url ? site.page.live_url.replace(/^https?:\/\//, "") : "Not published") : site === null ? "Not written" : ""}</span>
          </span>
        </button>

        <div className="home-side">
          {next && (
            <section className="now">
              <span>{next.label}</span>
              <h2>{next.title}</h2>
              <p>{next.text}</p>
              <button className="primary" onClick={() => goTo(next.view)}>
                {next.action}
                <ArrowRight size={16} strokeWidth={1.6} aria-hidden="true" />
              </button>
            </section>
          )}

          <button className="panel home-card" onClick={() => goTo("warroom")}>
            <span className="home-head">
              <b>Review</b>
              <span className="quiet">{report ? verdict(report.liftoff_score) : seen ? "Not reviewed" : ""}</span>
            </span>
            {report && (
              <span className="home-score">
                <span className="score-m">
                  <CountUp to={report.liftoff_score} />
                </span>
                <span className="bars">
                  {PERSONAS.map((p) => (
                    <span key={p.key}>
                      <span>{p.label}</span>
                      <i style={{ "--v": report[p.key].score / 100 } as React.CSSProperties} />
                      <span>{report[p.key].score}</span>
                    </span>
                  ))}
                </span>
              </span>
            )}
          </button>

          <section className="panel home-card">
            <button className="home-head" onClick={() => goTo("leads")}>
              <b>People</b>
              <span className="quiet">{seen?.people.length || (seen ? "Nobody yet" : "")}</span>
            </button>
            {seen && seen.people.length > 0 && (
              <ul className="rows">
                {seen.people.slice(0, 3).map((p) => (
                  <li key={p.id}>
                    <span>{p.name || p.email}</span>
                    <span className="quiet">{timeAgo(p.captured_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {seen && seen.waiting.length > 0 && (
            <section className="panel home-card waiting">
              <h2>Waiting for you</h2>
              <ul className="rows">
                {seen.waiting.map((w) => (
                  <li key={w.text}>
                    <button onClick={() => goTo(w.view)}>
                      <span>{w.text}</span>
                      <ChevronRight size={16} strokeWidth={1.6} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
