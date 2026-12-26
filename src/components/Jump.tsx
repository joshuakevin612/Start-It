import { useEffect, useState } from "react";
import { goTo } from "../nav";

export type Place = { id: string; label: string };

/** Ctrl+K: type a few letters, press Enter, you are there. Not animated: it is used from the keyboard. */
export default function Jump({ places }: { places: Place[] }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      setOpen((o) => !o);
      setText("");
      setAt(0);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  if (!open) return null;
  const shown = places.filter((p) => p.label.toLowerCase().includes(text.trim().toLowerCase()));
  const pick = (p?: Place) => {
    if (!p) return;
    setOpen(false);
    goTo(p.id, true);
  };
  return (
    <div className="backdrop jump-back" onClick={() => setOpen(false)}>
      <div className="dialog jump" role="dialog" aria-label="Go to a page" onClick={(e) => e.stopPropagation()}>
        <input
          autoFocus
          aria-label="Type a page name"
          placeholder="Where to?"
          value={text}
          onChange={(e) => (setText(e.target.value), setAt(0))}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
            else if (e.key === "Enter") pick(shown[at]);
            else if (e.key === "ArrowDown") (e.preventDefault(), setAt((i) => Math.min(i + 1, shown.length - 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setAt((i) => Math.max(i - 1, 0)));
          }}
        />
        <ul>
          {shown.map((p, i) => (
            <li key={p.id}>
              <button type="button" className={i === at ? "on" : ""} onMouseEnter={() => setAt(i)} onClick={() => pick(p)}>
                {p.label}
              </button>
            </li>
          ))}
          {shown.length === 0 && <li className="hint">Nothing by that name.</li>}
        </ul>
      </div>
    </div>
  );
}
