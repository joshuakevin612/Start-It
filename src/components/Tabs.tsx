import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export type Tab = { id: string; label: ReactNode; body: ReactNode };

/** A row of choices with one highlight that slides to the chosen one. */
export function Segments<T extends string>({ items, value, onPick, label, role = "tab", controls }: { items: { id: T; label: ReactNode }[]; value: T; onPick: (id: T) => void; label: string; role?: "tab" | "radio"; controls?: string }) {
  const bar = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ x: number; w: number } | null>(null);
  const chosen = role === "tab" ? "aria-selected" : "aria-checked";
  useLayoutEffect(() => {
    const place = () => {
      const el = bar.current?.querySelector<HTMLElement>(`[${chosen}="true"]`);
      if (el) setAt({ x: el.offsetLeft, w: el.offsetWidth });
    };
    place();
    const watch = new ResizeObserver(place);
    if (bar.current) watch.observe(bar.current);
    return () => watch.disconnect();
  }, [value, items.length, chosen]);
  const step = (by: number) => {
    const next = items[(items.findIndex((i) => i.id === value) + by + items.length) % items.length];
    onPick(next.id);
    requestAnimationFrame(() => bar.current?.querySelector<HTMLElement>(`[${chosen}="true"]`)?.focus());
  };
  return (
    <div
      ref={bar}
      className="seg-bar"
      role={role === "tab" ? "tablist" : "radiogroup"}
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") (e.preventDefault(), step(1));
        else if (e.key === "ArrowLeft") (e.preventDefault(), step(-1));
      }}
    >
      {at && <i className="seg-pill" aria-hidden="true" style={{ transform: `translateX(${at.x}px)`, width: at.w }} />}
      {items.map((t) => (
        <button key={t.id} type="button" role={role} {...{ [chosen]: t.id === value }} aria-controls={controls} tabIndex={t.id === value ? 0 : -1} onClick={() => onPick(t.id)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** One section at a time instead of a long page. */
export default function Tabs({ tabs, label }: { tabs: Tab[]; label: string }) {
  const [picked, setPicked] = useState(tabs[0]?.id);
  const panel = useId();
  const current = tabs.find((t) => t.id === picked) ?? tabs[0];
  if (!current) return null;
  return (
    <div className="seg">
      <Segments items={tabs} value={current.id} onPick={setPicked} label={label} controls={panel} />
      <div role="tabpanel" id={panel}>
        {current.body}
      </div>
    </div>
  );
}
