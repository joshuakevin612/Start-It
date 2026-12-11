/** How many visits to a page show its "How to use it" box open before it starts closed. */
export const SHOW_FIRST = 3;

export type HowToState = { visits: number; pref?: "open" | "closed" };

export function parseHowTo(raw: string | null): HowToState {
  try {
    const v = raw ? JSON.parse(raw) : null;
    if (v && typeof v.visits === "number" && v.visits >= 0) {
      return { visits: Math.floor(v.visits), pref: v.pref === "open" || v.pref === "closed" ? v.pref : undefined };
    }
  } catch {
    /* damaged value: start again */
  }
  return { visits: 0 };
}

/** Open for the first few visits; after that closed. A choice the owner made always wins. */
export function isHowToOpen(s: HowToState): boolean {
  return s.pref ? s.pref === "open" : s.visits < SHOW_FIRST;
}

export const howToKey = (id: string) => `startit.howto.${id}`;

export function loadHowTo(id: string): HowToState {
  try {
    return parseHowTo(localStorage.getItem(howToKey(id)));
  } catch {
    return { visits: 0 };
  }
}

export function saveHowTo(id: string, s: HowToState) {
  try {
    localStorage.setItem(howToKey(id), JSON.stringify(s));
  } catch {
    /* storage unavailable: the box simply opens again next time */
  }
}
