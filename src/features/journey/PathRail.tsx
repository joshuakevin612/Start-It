import { Fragment } from "react";
import { currentStep, journey } from "../../lib/journey";
import { useJourneyFacts } from "./useJourney";
import "./journey.css";

/** Optional extras, shown under the step they help with. */
const EXTRAS: Record<string, { view: string; label: string; hint: string }> = {
  page: { view: "moodboard", label: "Choose a look", hint: "Optional: copy the colours and fonts of websites you like" },
  talk: { view: "testimonials", label: "Kind words", hint: "Optional: collect testimonials and show them on your page" },
};

export default function PathRail({ view, go }: { view: string; go: (view: string) => void }) {
  const facts = useJourneyFacts((s) => s.facts);
  const steps = journey(facts);
  const current = currentStep(steps);
  const plain = (id: string, label: string, hint: string) => (
    <button className={view === id ? "active" : ""} title={hint} onClick={() => go(id)}>
      {label}
    </button>
  );
  return (
    <>
      {plain("start", "Home", "Where you are and what to do next")}
      <p className="rail-label">Your path</p>
      {steps.map((s) => (
        <Fragment key={s.id}>
          <button
            className={view === s.view ? "active" : ""}
            title={s.why}
            data-mark={s.done ? "✓" : s.number}
            data-state={s.done ? "done" : current?.id === s.id ? "current" : "todo"}
            aria-current={view === s.view ? "page" : undefined}
            onClick={() => go(s.view)}
          >
            {s.title}
          </button>
          {EXTRAS[s.id] && (
            <button className={`sub${view === EXTRAS[s.id].view ? " active" : ""}`} title={EXTRAS[s.id].hint} onClick={() => go(EXTRAS[s.id].view)}>
              {EXTRAS[s.id].label}
            </button>
          )}
        </Fragment>
      ))}
      <p className="rail-label">Help</p>
      {plain("cofounder", "Ask for advice", "Chat with an AI partner that knows your idea")}
      <div className="rail-space" />
      {plain("keys", "Keys & accounts", "Connect the accounts StartIt needs")}
      {plain("settings", "Settings", "Options for how StartIt runs")}
    </>
  );
}
