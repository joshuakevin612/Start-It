import { useEffect } from "react";
import { create } from "zustand";
import { api } from "../../ipc";
import { launchpadApi } from "../../ipc/launchpad";
import { UNKNOWN, type JourneyFacts } from "../../lib/journey";
import { useLaunchpad } from "../launchpad/state";

export const useJourneyFacts = create<{ facts: JourneyFacts }>(() => ({ facts: UNKNOWN }));

/** Reads the real state of the selected idea. A failed read stays "still checking" instead of pretending. */
async function readFacts(): Promise<JourneyFacts> {
  const settle = <T,>(p: Promise<T>): Promise<T | null> => p.catch(() => null);
  const store = useLaunchpad.getState();
  if (!store.loaded) await settle(store.load());
  const { selectedId: id, loaded } = useLaunchpad.getState();
  const providers = await settle(api.providers());
  const hasKey = providers && providers.some((p) => p.enabled && (p.has_key || p.kind === "openai_compatible"));
  if (!loaded) return { ...UNKNOWN, hasKey };
  if (!id) return { hasKey, hasIdea: false, hasBrief: false, tested: false, hasPage: false, published: false, people: 0, contacted: 0 };
  const [brief, reports, landing, leads] = await Promise.all([
    settle(launchpadApi.brief(id)),
    settle(launchpadApi.warRoomReports(id)),
    // null is a real answer here ("no page yet"), so only a failed read becomes "unknown".
    launchpadApi.landing(id).then((page) => ({ page }), () => null),
    settle(launchpadApi.leads(id)),
  ]);
  return {
    hasKey,
    hasIdea: true,
    hasBrief: brief && brief.latest !== null,
    tested: reports && reports.length > 0,
    hasPage: landing && landing.page !== null,
    published: landing && !!landing.page?.live_url,
    people: leads && leads.filter((l) => l.source === "landing").length,
    contacted: leads && leads.filter((l) => l.stage !== "new").length,
  };
}

/** Keeps the progress marks current. Mount once. */
export function useJourneyWatch(view: string) {
  const selected = useLaunchpad((s) => s.selectedId);
  useEffect(() => {
    let live = true;
    const load = () => void readFacts().then((facts) => live && useJourneyFacts.setState({ facts }));
    load();
    const timer = window.setInterval(load, 3000);
    window.addEventListener("focus", load);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [selected, view]);
}
