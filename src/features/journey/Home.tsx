import { useEffect, useState } from "react";
import { launchpadApi } from "../../ipc/launchpad";
import { useLaunchpad, useSelected } from "../launchpad/state";
import { currentStep, journey } from "../../lib/journey";
import { goTo } from "../../nav";
import { useJourneyFacts } from "./useJourney";
import "./journey.css";

export default function Home() {
  const facts = useJourneyFacts((s) => s.facts);
  const steps = journey(facts);
  const current = currentStep(steps);
  const done = steps.filter((s) => s.done === true).length;
  const needsKey = facts.hasKey === false;
  const idea = useSelected();
  const several = useLaunchpad((s) => s.ventures.length > 1);
  const [waiting, setWaiting] = useState<{ text: string; view: string }[]>([]);
  const id = idea?.id;
  useEffect(() => {
    setWaiting([]);
    if (id) void launchpadApi.waiting(id).then(setWaiting, () => {});
  }, [id]);

  return (
    <div className="page start">
      <h2>Find out if anyone wants your idea</h2>
      <p className="hint" role="status">
        {idea && (
          <>
            Your idea: <b>{idea.name}</b>
            {several && " (change it on “Describe your idea”)"} ·{" "}
          </>
        )}
        {done} of {steps.length} steps done
      </p>
      <div className="start-bar" aria-hidden="true">
        <span style={{ width: `${(done / steps.length) * 100}%` }} />
      </div>

      {needsKey ? (
        <section className="now">
          <p className="now-label">Do this first</p>
          <h3>Connect an AI account</h3>
          <p>StartIt uses an AI to help you write and test your idea. Connecting one takes about five minutes, and the page shows you exactly where to click.</p>
          <button className="primary big" onClick={() => goTo("keys")}>
            Connect an AI account
          </button>
        </section>
      ) : current ? (
        <section className="now">
          <p className="now-label">
            What to do now · Step {current.number} of {steps.length}
          </p>
          <h3>{current.title}</h3>
          <p>{current.todo}</p>
          <p className="hint">
            <b>Why:</b> {current.why}
          </p>
          <button className="primary big" onClick={() => goTo(current.view)}>
            {current.title}
          </button>
        </section>
      ) : done === steps.length ? (
        <section className="now">
          <p className="now-label">You finished the path</p>
          <h3>Now decide</h3>
          <p>
            {facts.people} {facts.people === 1 ? "person has" : "people have"} left their email and you have been in touch with {facts.contacted}. Keep going if they would really use or pay for it. If not, change the
            idea and run the steps again: that is a good result too.
          </p>
          <div className="actions">
            <button className="primary" onClick={() => goTo("leads")}>
              See your people
            </button>
            <button onClick={() => goTo("venture")}>Change your idea</button>
          </div>
        </section>
      ) : (
        <p className="hint">Checking where you are… If this stays, open the first step below.</p>
      )}

      {waiting.length > 0 && (
        <section className="waiting">
          <h2>Waiting for you</h2>
          <ul>
            {waiting.map((w) => (
              <li key={w.text}>
                <span>{w.text}</span> <button onClick={() => goTo(w.view)}>Open</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <h2>Your five steps</h2>
      <ol className="path">
        {steps.map((s) => (
          <li key={s.id} data-step={s.id} data-done={String(s.done)} className={current?.id === s.id ? "next" : ""}>
            <span className="path-mark" aria-hidden="true">
              {s.done ? "✓" : s.number}
            </span>
            <div>
              <h3>{s.title}</h3>
            </div>
            <button onClick={() => goTo(s.view)}>{s.done ? "Look again" : "Open"}</button>
          </li>
        ))}
      </ol>
    </div>
  );
}
