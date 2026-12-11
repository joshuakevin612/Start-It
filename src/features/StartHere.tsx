import { useCallback, useEffect, useState } from "react";
import HowTo from "../components/HowTo";
import Term from "../components/Term";
import { api } from "../ipc";
import { devopsApi } from "../ipc/devops";
import { keysApi } from "../ipc/keys";
import { launchpadApi } from "../ipc/launchpad";
import { buildChecklist, nextStep, progress, type StartFacts, type StartItem } from "../lib/startHere";
import { goTo } from "../nav";
import { useStore } from "../store";

const UNKNOWN: Omit<StartFacts, "hasFolder"> = {
  hasKey: null,
  hasVenture: null,
  hasBrief: null,
  hasWarRoom: null,
  hasLanding: null,
  vercel: null,
  blob: null,
  published: null,
};

/** Reads the real state of the app. A failed read stays "still checking" instead of pretending. */
async function readFacts(): Promise<Omit<StartFacts, "hasFolder">> {
  const settle = async <T,>(p: Promise<T>): Promise<T | null> => p.catch(() => null);
  const [providers, ventures, vercel] = await Promise.all([settle(api.providers()), settle(launchpadApi.ventures()), settle(devopsApi.vercel(""))]);
  const facts = { ...UNKNOWN };
  if (providers) facts.hasKey = providers.some((p) => p.enabled && (p.has_key || p.kind === "openai_compatible"));
  if (vercel) facts.vercel = vercel.connected;
  if (ventures) {
    facts.hasVenture = ventures.length > 0;
    const per = await Promise.all(
      ventures.map(async (v) => {
        const [brief, reports, landing, blob] = await Promise.all([
          settle(launchpadApi.brief(v.id)),
          settle(launchpadApi.warRoomReports(v.id)),
          // null is a real answer here ("no page yet"), so only a failed read becomes "unknown".
          launchpadApi.landing(v.id).then((page) => ({ page }), () => null),
          settle(keysApi.blobStatus(v.id)),
        ]);
        return { brief, reports, landing, blob };
      }),
    );
    const some = <T,>(pick: (p: (typeof per)[number]) => T | null | undefined, test: (v: T) => boolean): boolean | null => {
      if (per.length === 0) return false;
      const values = per.map(pick);
      if (values.some((v) => v != null && test(v))) return true;
      return values.some((v) => v == null) ? null : false;
    };
    facts.hasBrief = some((p) => p.brief, (b) => b.latest !== null);
    facts.hasWarRoom = some((p) => p.reports, (r) => r.length > 0);
    facts.hasLanding = some((p) => p.landing, (l) => l.page !== null);
    facts.blob = some((p) => p.blob, (b) => b.connected);
    facts.published = some((p) => p.landing, (l) => !!l.page?.live_url);
  }
  return facts;
}

export default function StartHere() {
  const workspace = useStore((s) => s.workspace);
  const openFolder = useStore((s) => s.openFolder);
  const [facts, setFacts] = useState(UNKNOWN);
  const load = useCallback(() => void readFacts().then(setFacts), []);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 4000);
    window.addEventListener("focus", load);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [load]);

  const items = buildChecklist({ ...facts, hasFolder: !!workspace });
  const { done, total } = progress(items);
  const next = nextStep(items);

  const act = (item: StartItem) => (item.action.kind === "folder" ? void openFolder() : goTo(item.action.view));

  return (
    <div className="page start">
      <h2>Start here</h2>
      <HowTo
        id="start"
        what="A checklist of the steps from an idea to a published page. Each tick is read from what you have really done in StartIt, so it is always accurate."
        steps={[
          "Go down the list from the top. Click the button on the first step that is not ticked.",
          "Come back here any time: ticks appear by themselves when a step is done.",
          "You can skip steps. The ones about AI keys and Vercel are only needed for the features that use them.",
        ]}
      />

      <div className="start-areas">
        <section className="start-area">
          <h3>Forge: build the product</h3>
          <p>
            Where you build. Edit files, keep <Term k="git">saved versions</Term> of your project and run AI helpers (<Term k="agent">agents</Term>) that write code
            for you. Pick <b>Forge</b> at the top left of the bar on the left.
          </p>
        </section>
        <section className="start-area">
          <h3>Launchpad: shape the business</h3>
          <p>
            Where you plan. Describe your idea, have it reviewed, write a landing page, put it online and collect emails.
            Pick <b>Launchpad</b> at the top left of the bar on the left.
          </p>
        </section>
      </div>

      <h2>
        Your checklist{" "}
        <span className="hint" role="status">
          {done} of {total} done
        </span>
      </h2>
      <div className="start-bar" aria-hidden="true">
        <span style={{ width: `${(done / total) * 100}%` }} />
      </div>
      <ul className="start-list">
        {items.map((item) => (
          <li key={item.id} data-step={item.id} data-done={String(item.done)} className={`start-item${item.done ? " done" : ""}${next?.id === item.id ? " next" : ""}`}>
            <span className="start-mark" aria-hidden="true">
              {item.done ? "✓" : item.done === null ? "…" : "○"}
            </span>
            <div>
              <h3>
                {item.title}
              </h3>
              <p className="hint">{item.why}</p>
              {item.note && !item.done && <p className="warn">{item.note}</p>}
            </div>
            {item.done === true ? (
              <span className="ok" aria-label="Done">
                Done ✓
              </span>
            ) : item.done === null ? (
              <span className="hint">Checking…</span>
            ) : (
              <button className={next?.id === item.id ? "primary" : ""} onClick={() => act(item)}>
                {item.button}
              </button>
            )}
          </li>
        ))}
      </ul>
      <p className="hint">
        Stuck anywhere? Every page has a short help box at the top, and the Cofounder (in Launchpad) can answer questions about your idea.
      </p>
    </div>
  );
}
