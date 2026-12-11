import { journey, STEPS } from "./lib/journey";
import { useJourneyFacts } from "./features/journey/useJourney";

/** "You are here" tag in the footer, like the sector readout on goabuilds. */
export default function Where({ view }: { view: string }) {
  const facts = useJourneyFacts((s) => s.facts);
  const step = journey(facts).find((s) => s.view === view);
  const names: Record<string, string> = { start: "Home", keys: "Keys and accounts", settings: "Settings", cofounder: "Ask for advice", moodboard: "Choose a look", testimonials: "Kind words" };
  const text = step ? `Step ${step.number} of ${STEPS.length} · ${step.title}` : (names[view] ?? "");
  return text ? (
    <span className="where">
      <i aria-hidden="true" /> You are here: <b>{text}</b>
    </span>
  ) : null;
}
