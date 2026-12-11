import More from "../../components/More";
import { journey, STEPS } from "../../lib/journey";
import { goTo } from "../../nav";
import { useJourneyFacts } from "./useJourney";
import "./journey.css";

/** Top of a step's page: where you are, what to do and why. */
export function StepHeader({ view }: { view: string }) {
  const facts = useJourneyFacts((s) => s.facts);
  const step = journey(facts).find((s) => s.view === view);
  if (!step) return null;
  return (
    <section className="step-head" aria-label="Where you are">
      <p className="now-label">
        Step {step.number} of {STEPS.length}
        {step.done && <span className="ok"> · Done ✓</span>}
      </p>
      <h2>{step.title}</h2>
      <p>{step.todo}</p>
      <More label="Why do this?">
        <p className="hint">{step.why}</p>
      </More>
    </section>
  );
}

/** Bottom of a step's page: what comes next. */
export function StepNext({ view }: { view: string }) {
  const facts = useJourneyFacts((s) => s.facts);
  const steps = journey(facts);
  const at = steps.findIndex((s) => s.view === view);
  if (at < 0) return null;
  const step = steps[at];
  const next = steps[at + 1];
  return (
    <section className="step-next">
      {next ? (
        step.done ? (
          <button className="primary big" onClick={() => goTo(next.view)}>
            Next: {next.title}
          </button>
        ) : (
          <button className="link" onClick={() => goTo(next.view)}>
            Skip to “{next.title}”
          </button>
        )
      ) : (
        <button className="link" onClick={() => goTo("start")}>
          Back to Home
        </button>
      )}
    </section>
  );
}
