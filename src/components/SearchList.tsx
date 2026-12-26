import { Search } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Segments } from "./Tabs";

export type SearchItem = {
  id: number;
  at: number;
  title: string;
  /** What it was about, after the title. */
  about?: string;
  /** Short words at the right of the line. */
  tag?: ReactNode;
  failed?: boolean;
  /** Everything the search box looks through besides the title. */
  words: string;
  body: ReactNode;
};

const PAGE = 25;

/** "Today", "Yesterday" or the date. */
export function dayName(at: number, now = Date.now()): string {
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "long", year: new Date(at).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" });
}

/** A long record people can search: grouped by day, one line each, the rest on click. */
export default function SearchList({ items, label, empty, failedLabel = "Failed" }: { items: SearchItem[]; label: string; empty: string; failedLabel?: string }) {
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<"all" | "failed">("all");
  const [limit, setLimit] = useState(PAGE);
  const failed = items.filter((i) => i.failed).length;
  const found = useMemo(() => {
    const parts = query.toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((i) => (only === "all" || i.failed) && parts.every((p) => `${i.title} ${i.about ?? ""} ${i.words} ${dayName(i.at)}`.toLowerCase().includes(p)));
  }, [items, query, only]);
  if (items.length === 0) return <p className="hint">{empty}</p>;

  const days: { name: string; items: SearchItem[] }[] = [];
  for (const i of found.slice(0, limit)) {
    const name = dayName(i.at);
    if (days.at(-1)?.name !== name) days.push({ name, items: [] });
    days.at(-1)!.items.push(i);
  }

  return (
    <div className="search-list">
      <div className="search-bar">
        <label className="search-box">
          <Search size={16} strokeWidth={1.6} aria-hidden="true" />
          <input type="search" aria-label={label} placeholder={label} value={query} onChange={(e) => (setQuery(e.target.value), setLimit(PAGE))} />
        </label>
        {failed > 0 && (
          <Segments
            role="radio"
            label="Which to show"
            value={only}
            onPick={(v) => (setOnly(v), setLimit(PAGE))}
            items={[
              { id: "all", label: "All" },
              { id: "failed", label: `${failedLabel} ${failed}` },
            ]}
          />
        )}
      </div>
      {found.length === 0 && <p className="hint search-none">Nothing matches “{query}”.</p>}
      {days.map((d) => (
        <section key={d.name}>
          <h3>{d.name}</h3>
          {d.items.map((i) => (
            <details key={i.id} className="fold">
              <summary>
                <span className="fold-title">
                  {i.title}
                  {i.about && <span className="quiet">{i.about}</span>}
                </span>
                <span className="search-tag" data-failed={i.failed}>{i.tag}</span>
                <time className="quiet">{new Date(i.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</time>
              </summary>
              <div className="fold-body">{i.body}</div>
            </details>
          ))}
        </section>
      ))}
      {found.length > limit && (
        <button className="search-more" onClick={() => setLimit(limit + PAGE)}>
          Show {Math.min(PAGE, found.length - limit)} more
        </button>
      )}
    </div>
  );
}
