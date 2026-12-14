import { useState, type ReactNode } from "react";

export type Tab = { id: string; label: string; body: ReactNode };

/** One section at a time instead of a long page. */
export default function Tabs({ tabs, label }: { tabs: Tab[]; label: string }) {
  const [picked, setPicked] = useState(tabs[0]?.id);
  const current = tabs.find((t) => t.id === picked) ?? tabs[0];
  return (
    <div className="seg">
      <div className="seg-bar" role="tablist" aria-label={label}>
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={t.id === current.id} onClick={() => setPicked(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel">{current.body}</div>
    </div>
  );
}
