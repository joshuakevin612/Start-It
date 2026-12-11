import { useEffect, useState, type ReactNode } from "react";
import { isHowToOpen, loadHowTo, saveHowTo } from "../lib/howto";
import "./components.css";

/**
 * The "what this page is and how to use it" box at the top of every page.
 * Open for the first few visits, then closed; whatever the owner picks is remembered per page.
 */
export default function HowTo({
  id,
  what,
  steps,
  children,
}: {
  id: string;
  what: ReactNode;
  steps: ReactNode[];
  children?: ReactNode;
}) {
  const [state, setState] = useState(() => loadHowTo(id));
  const [open, setOpen] = useState(() => isHowToOpen(state));

  // Count this visit once. The box stays as it was drawn; the next visit uses the new count.
  useEffect(() => {
    const now = loadHowTo(id);
    saveHowTo(id, { ...now, visits: now.visits + 1 });
    setState({ ...now, visits: now.visits + 1 });
  }, [id]);

  function toggle() {
    const next = !open;
    setOpen(next);
    const updated = { ...state, pref: next ? ("open" as const) : ("closed" as const) };
    setState(updated);
    saveHowTo(id, updated);
  }

  return (
    <section className="howto" data-howto={id} aria-label="How this page works">
      <button type="button" className="howto-head" aria-expanded={open} onClick={toggle}>
        <span className="howto-caret" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
        {open ? "What this is and how to use it" : "Show help for this page"}
      </button>
      {open && (
        <div className="howto-body">
          <p>
            <strong>What this is.</strong> {what}
          </p>
          {steps.length > 0 && (
            <>
              <p>
                <strong>How to use it</strong>
              </p>
              <ol>
                {steps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
            </>
          )}
          {children}
        </div>
      )}
    </section>
  );
}
