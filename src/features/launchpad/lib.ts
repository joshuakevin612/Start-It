// Pure helpers for the Launchpad pages.
import type { BriefField, StaleItem, Tokens } from "../../ipc/launchpad";

export const FIELD_LABELS: Record<string, string> = {
  name: "Name",
  one_liner: "One-liner",
  problem: "Problem",
  target_customer: "Target customer",
  market: "Market",
  solution: "Solution",
  differentiation: "Differentiation",
  revenue_model: "Revenue model",
  pricing: "Pricing",
  competitors: "Competitors",
  feasibility: "Feasibility",
  risks: "Risks",
  goals: "Goals",
  open_questions: "Open questions",
};

export const TOPIC_LABELS: Record<string, string> = {
  customers: "Customers",
  market: "Market",
  revenue: "Revenue",
  differentiation: "Differentiation",
  feasibility: "Feasibility",
};

export const fieldLabel = (field: string) => FIELD_LABELS[field] ?? field;

/** "built on brief v3; brief is now v5. Changed: pricing, target customer" */
export function staleMessage(item: StaleItem, what: string): string {
  const changed = item.changed.map((f) => fieldLabel(f).toLowerCase()).join(", ");
  return `You have changed your idea (${changed}) since this ${what} was made. It may be out of date: make a new one when you are ready.`;
}

/** One question per line, blank lines dropped. */
export const splitLines = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

/** Web addresses typed one per line or separated by commas or spaces. */
export const splitUrls = (text: string): string[] =>
  text
    .split(/[\s,]+/)
    .map((l) => l.trim())
    .filter(Boolean);

/** Black or white, whichever reads better on a #rrggbb background. Returns null for other formats. */
export function readableOn(hex: string): "#000000" | "#ffffff" | null {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return l > 0.179 ? "#000000" : "#ffffff";
}

export type Role = { role: string; color: string };
export function roleList(tokens: Tokens): Role[] {
  const r = tokens.roles;
  const pairs: [string, string | null][] = [
    ["Background", r.background],
    ["Text", r.text],
    ["Accent", r.accent],
  ];
  const out: Role[] = [];
  for (const [role, color] of pairs) if (color) out.push({ role, color });
  return out;
}

export const hasContent = (b: Record<BriefField, string>) => Object.values(b).some((v) => v.trim() !== "");

/** Persona labels in the order the War Room shows them. */
export const PERSONAS = [
  { key: "skeptic", label: "Skeptic", blurb: "Challenges demand, differentiation and viability" },
  { key: "champion", label: "Champion", blurb: "Finds the opportunities and the best honest case" },
  { key: "operator", label: "Operator", blurb: "Judges execution, resources, costs and feasibility" },
] as const;

export const liftoff = (a: number, b: number, c: number) => Math.round((a + b + c) / 3);

export const timeAgo = (ms: number, now = Date.now()): string => {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString();
};

export const STAGES = ["new", "contacted", "interested", "customer", "not_interested"] as const;
const STAGE_LABELS: Record<(typeof STAGES)[number], string> = { new: "New", contacted: "Contacted", interested: "Interested", customer: "Customer", not_interested: "Not interested" };
export const stageLabel = (stage: (typeof STAGES)[number]) => STAGE_LABELS[stage] ?? stage;
export const REPLY_LABELS = { interested: "interested", question: "a question", not_interested: "not interested", none: "no reply" } as const;

/** A date field's value (local day) to the start of that day in ms; empty means no date. */
export const dateMs = (value: string): number | null => (value ? new Date(`${value}T00:00:00`).getTime() : null);

export function dateValue(ms: number | null): string {
  if (ms === null) return "";
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
