// Pure helpers for the developer-operations pages.
import type { Day } from "../../ipc/devops";

export type Cell = { day: string; count: number; level: 0 | 1 | 2 | 3 | 4 } | null;
export type Heatmap = { weeks: Cell[][]; months: { label: string; col: number }[]; max: number };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86_400_000;

const parse = (label: string) => Date.parse(`${label}T00:00:00Z`);
const format = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Local calendar day of a Date as YYYY-MM-DD. */
export function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Columns are weeks (Sunday first), rows are weekdays. Covers the 365 days ending at `end`;
 * cells outside that range are null. Levels scale with the busiest day, 0 only for no commits.
 */
export function heatmap(days: Day[], end: string): Heatmap {
  const counts = new Map(days.map((d) => [d.day, d.count]));
  const last = parse(end);
  const first = last - 364 * DAY_MS;
  const start = first - new Date(first).getUTCDay() * DAY_MS;
  const max = Math.max(0, ...days.map((d) => d.count));
  const weeks: Cell[][] = [];
  const months: Heatmap["months"] = [];
  for (let week = 0, t = start; t <= last; week++) {
    const column: Cell[] = [];
    for (let row = 0; row < 7; row++, t += DAY_MS) {
      if (t < first || t > last) {
        column.push(null);
        continue;
      }
      const day = format(t);
      const count = counts.get(day) ?? 0;
      const level = count === 0 ? 0 : (Math.min(4, Math.max(1, Math.ceil((4 * count) / max))) as 1 | 2 | 3 | 4);
      column.push({ day, count, level });
      if (new Date(t).getUTCDate() === 1 || t === first) {
        const label = MONTHS[new Date(t).getUTCMonth()];
        // A first month of one or two weeks has no room for its name; the next month takes the place.
        if (months.length && week - months[months.length - 1].col < 3) months.pop();
        months.push({ label, col: week });
      }
    }
    weeks.push(column);
  }
  return { weeks, months, max };
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60} min`;
  return `${Math.round(h / 24)} days`;
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;

export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return plural(Math.floor(s / 3600), "hour");
  return plural(Math.floor(s / 86_400), "day");
}

export const when = (ms: number) => new Date(ms).toLocaleString();

export const PRIORITY: Record<number, string> = { 1: "Important", 2: "Normal", 3: "Can wait" };

export const percent = (n: number, whole: number) => (whole === 0 ? 0 : Math.round((n / whole) * 100));

/** `datetime-local` input value for a timestamp, in the user's time zone. */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return `${localDay(d)}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export const fromLocalInput = (value: string): number | null => {
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
};

/** The `n` days ending at `end`, with zero for days that had no activity. */
export function lastDays(days: Day[], n: number, end: string): Day[] {
  const counts = new Map(days.map((d) => [d.day, d.count]));
  const last = parse(end);
  return Array.from({ length: n }, (_, i) => {
    const day = format(last - (n - 1 - i) * DAY_MS);
    return { day, count: counts.get(day) ?? 0 };
  });
}

/** "feat(ui): add dark mode" → "Add dark mode". The short codes in front mean nothing to most people. */
export function plainSubject(subject: string): string {
  const text = subject.replace(/^(feat|fix|chore|docs|style|refactor|perf|test|build|ci|revert)(\([^)]*\))?!?:\s*/i, "").trim() || subject;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
