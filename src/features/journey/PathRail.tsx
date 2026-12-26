import { AppWindow, House, Lightbulb, MessageCircle, Palette, Quote, Scale, Send, Users, type LucideIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import Tick from "../../components/Tick";
import { currentStep, journey, type StepId } from "../../lib/journey";
import IdeaMenu from "../launchpad/IdeaMenu";
import { useJourneyFacts } from "./useJourney";

const ICONS: Record<StepId, LucideIcon> = { idea: Lightbulb, test: Scale, page: AppWindow, share: Send, talk: Users };
const EXTRAS: Partial<Record<StepId, { view: string; label: string; icon: LucideIcon }>> = {
  page: { view: "moodboard", label: "Design", icon: Palette },
  talk: { view: "testimonials", label: "Customer quotes", icon: Quote },
};

export default function PathRail({ view, go }: { view: string; go: (view: string) => void }) {
  const facts = useJourneyFacts((s) => s.facts);
  const steps = journey(facts);
  const current = currentStep(steps);
  const list = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ y: number; h: number } | null>(null);

  // One highlight that slides to the page you pick.
  useLayoutEffect(() => {
    const el = list.current?.querySelector<HTMLElement>("button.active");
    setAt(el ? { y: el.offsetTop, h: el.offsetHeight } : null);
  }, [view]);

  const item = (id: string, label: string, Icon: LucideIcon, state?: "done" | "current" | "todo") => (
    <button key={id} className={view === id ? "active" : ""} data-state={state} aria-current={view === id ? "page" : undefined} onClick={() => go(id)}>
      <Icon size={17} strokeWidth={1.6} aria-hidden="true" />
      <span>{label}</span>
      {state === "done" && <Tick />}
      {state === "current" && <i className="dot" title="Next step" />}
    </button>
  );

  return (
    <>
      <IdeaMenu />
      <div className="rail-list" ref={list}>
        {at && <div className="rail-pill" aria-hidden="true" style={{ transform: `translateY(${at.y}px)`, height: at.h }} />}
        {item("start", "Home", House)}
        <div className="rail-gap" />
        {steps.map((s) => [
          item(s.view, s.short, ICONS[s.id], s.done ? "done" : current?.id === s.id ? "current" : "todo"),
          EXTRAS[s.id] && item(EXTRAS[s.id]!.view, EXTRAS[s.id]!.label, EXTRAS[s.id]!.icon),
        ])}
        <div className="rail-gap" />
        {item("cofounder", "Advice", MessageCircle)}
      </div>
    </>
  );
}
