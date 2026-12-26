import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { journey } from "../../lib/journey";
import { goTo } from "../../nav";
import { useJourneyFacts } from "./useJourney";

/** The bar above every page: its name, what you can do here, help, and the way on once the page's work is done. */
export default function PageBar({ title, view, note, children }: { title: string; view?: string; note?: ReactNode; children?: ReactNode }) {
  const steps = journey(useJourneyFacts((s) => s.facts));
  const at = steps.findIndex((s) => s.view === view);
  const next = at >= 0 && steps[at].done ? steps[at + 1] : undefined;
  return (
    <header className="page-bar">
      <h1>{title}</h1>
      {note && <span className="page-note">{note}</span>}
      <div className="page-tools">
        {children}
        {next && (
          <button className="step-next" onClick={() => goTo(next.view)}>
            Next: {next.short}
            <ArrowRight size={16} strokeWidth={1.6} aria-hidden="true" />
          </button>
        )}
      </div>
    </header>
  );
}
