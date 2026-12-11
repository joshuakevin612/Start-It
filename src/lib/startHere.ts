/** The "Start here" checklist. Every flag comes from real app state; null means "still checking". */
export type StartFacts = {
  hasKey: boolean | null;
  hasFolder: boolean;
  hasVenture: boolean | null;
  hasBrief: boolean | null;
  hasWarRoom: boolean | null;
  hasLanding: boolean | null;
  vercel: boolean | null;
  blob: boolean | null;
  published: boolean | null;
};

export type StartAction = { kind: "goto"; view: string } | { kind: "folder" };
export type StartItem = {
  id: string;
  title: string;
  why: string;
  /** null while the answer is still being read. */
  done: boolean | null;
  action: StartAction;
  button: string;
  /** A short extra line, for example which of two things is still missing. */
  note?: string;
};

const all = (...v: (boolean | null)[]): boolean | null => (v.includes(false) ? false : v.includes(null) ? null : true);

export function buildChecklist(f: StartFacts): StartItem[] {
  // Blob storage is created by StartIt when the page is first published, so only Vercel is needed.
  const keysDone = all(f.vercel);
  return [
    {
      id: "key",
      title: "Add an AI key",
      why: "The AI features (assistant, Spark Session, War Room, Cofounder) need an account with an AI company.",
      done: f.hasKey,
      action: { kind: "goto", view: "keys" },
      button: "Add an AI key",
    },
    {
      id: "folder",
      title: "Open a project folder",
      why: "Forge works inside one folder on your computer. Pick an existing project or create an empty folder.",
      done: f.hasFolder,
      action: { kind: "folder" },
      button: "Open a folder",
    },
    {
      id: "venture",
      title: "Create a venture",
      why: "A venture is one business idea and everything built for it.",
      done: f.hasVenture,
      action: { kind: "goto", view: "venture" },
      button: "Create a venture",
    },
    {
      id: "spark",
      title: "Run a Spark Session",
      why: "Describe your idea in your own words. StartIt writes it up as a brief.",
      done: f.hasBrief,
      action: { kind: "goto", view: "venture" },
      button: "Start a Spark Session",
    },
    {
      id: "warroom",
      title: "Run the War Room",
      why: "Three AI reviewers test your idea and give it a Liftoff Score.",
      done: f.hasWarRoom,
      action: { kind: "goto", view: "warroom" },
      button: "Open the War Room",
    },
    {
      id: "landing",
      title: "Make a landing page",
      why: "A one-page website that explains your idea and collects emails.",
      done: f.hasLanding,
      action: { kind: "goto", view: "landing" },
      button: "Make a landing page",
    },
    {
      id: "connect",
      title: "Connect Vercel",
      why: "Vercel puts your page on the internet. StartIt also uses it to create the private storage that keeps the emails visitors leave.",
      done: keysDone,
      action: { kind: "goto", view: "keys" },
      button: "Connect it on the Keys page",
    },
    {
      id: "publish",
      title: "Publish your page",
      why: "Puts the landing page on the public internet.",
      done: f.published,
      action: { kind: "goto", view: "landing" },
      button: "Go to Publish",
    },
  ];
}

export function progress(items: StartItem[]) {
  return { done: items.filter((i) => i.done === true).length, total: items.length };
}

/** The first thing still to do, so the page can point at it. */
export const nextStep = (items: StartItem[]) => items.find((i) => i.done === false) ?? null;
