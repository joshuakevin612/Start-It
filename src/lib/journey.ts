/** The one guided path. Every flag comes from real app state; null means "still checking". */
export type JourneyFacts = {
  hasKey: boolean | null;
  hasIdea: boolean | null;
  hasBrief: boolean | null;
  tested: boolean | null;
  hasPage: boolean | null;
  published: boolean | null;
  people: number | null;
  /** People moved past "new": the owner has been in touch. */
  contacted: number | null;
};

export const UNKNOWN: JourneyFacts = {
  hasKey: null, hasIdea: null, hasBrief: null, tested: null, hasPage: null, published: null, people: null, contacted: null,
};

export type StepId = "idea" | "test" | "page" | "share" | "talk";

export type Step = {
  id: StepId;
  view: string;
  title: string;
  /** The one-word name in the menu. */
  short: string;
  /** Why this step matters. */
  why: string;
  /** What to do on the page. */
  todo: string;
  /** How the owner knows the step is finished. */
  doneWhen: string;
};

export const STEPS: Step[] = [
  {
    id: "idea",
    view: "venture",
    title: "Describe your idea",
    short: "Idea",
    why: "Everything else is built from this, so a clear idea gets you better advice and a better web page.",
    todo: "Tell StartIt about your idea in your own words, then answer its questions one at a time.",
    doneWhen: "your idea is written up",
  },
  {
    id: "test",
    view: "warroom",
    title: "Review your idea",
    short: "Review",
    why: "It is far cheaper to find the weak spots now than after you have spent months building.",
    todo: "Ask three AI reviewers to challenge your idea and read what worries them.",
    doneWhen: "you have a review with a score",
  },
  {
    id: "page",
    view: "landing",
    title: "Put your website online",
    short: "Website",
    why: "A real page that strangers can visit shows whether people care, which opinions from friends cannot.",
    todo: "Let StartIt write a one-page website, change anything you like, then publish it.",
    doneWhen: "your page has a web address",
  },
  {
    id: "share",
    view: "share",
    title: "Share your website",
    short: "Share",
    why: "Nobody will find the page by accident. The people who leave their email are your proof of interest.",
    todo: "Send your link to people who have the problem you want to solve.",
    doneWhen: "at least one person has left their email",
  },
  {
    id: "talk",
    view: "leads",
    title: "Talk to people",
    short: "People",
    why: "A short conversation tells you what they would pay for. This is how you decide what to do with the idea.",
    todo: "Write to the people who signed up and note what they say.",
    doneWhen: "you have been in touch with someone",
  },
];

export type StepState = Step & { number: number; done: boolean | null };

const DONE: Record<StepId, (f: JourneyFacts) => boolean | null> = {
  idea: (f) => f.hasBrief,
  test: (f) => f.tested,
  page: (f) => f.published,
  share: (f) => (f.people === null ? null : f.people > 0),
  talk: (f) => (f.contacted === null ? null : f.contacted > 0),
};

export const journey = (f: JourneyFacts): StepState[] => STEPS.map((s, i) => ({ ...s, number: i + 1, done: DONE[s.id](f) }));

/** The first step known to be unfinished; one that cannot be read does not hide the others. */
export function currentStep(steps: StepState[]): StepState | null {
  return steps.find((s) => s.done === false) ?? null;
}
