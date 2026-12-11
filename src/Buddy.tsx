import { useEffect, useState } from "react";
import logo from "./assets/logo.png";
import { currentStep, journey } from "./lib/journey";
import { goTo } from "./nav";
import { useJourneyFacts } from "./features/journey/useJourney";

/** A little star that lives in the corner. Click it and it says what to do next, from the real state of your idea. */
export default function Buddy() {
  const facts = useJourneyFacts((s) => s.facts);
  const steps = journey(facts);
  const current = currentStep(steps);
  const [open, setOpen] = useState(false);
  const [spin, setSpin] = useState(0);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => setOpen(false), 12000);
    return () => clearTimeout(t);
  }, [open]);

  const needsKey = facts.hasKey === false;
  const line = needsKey
    ? "First, connect an AI account. I will show you how."
    : current
      ? `Next up: ${current.title}. ${current.todo}`
      : steps.every((s) => s.done === true)
        ? "You finished all five steps. Look at who signed up, then decide."
        : "I am still checking where you are.";
  const target = needsKey ? "keys" : current?.view;

  return (
    <div className="buddy">
      {open && (
        <div className="buddy-bubble" role="status">
          <p>{line}</p>
          <div className="actions">
            {target && (
              <button className="primary" onClick={() => (goTo(target), setOpen(false))}>
                Take me there
              </button>
            )}
            <button onClick={() => setOpen(false)}>Later</button>
          </div>
        </div>
      )}
      <button className="buddy-star" aria-label="Ask the star what to do next" title="What should I do next?" onClick={() => (setOpen((o) => !o), setSpin((n) => n + 1))}>
        <img key={spin} src={logo} width={46} height={46} alt="" className={spin ? "spun" : ""} />
      </button>
    </div>
  );
}
