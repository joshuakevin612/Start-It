import { CircleHelp } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

/** Help for one page or tool, behind a button. Always starts closed: the page itself should be enough. */
export default function HowTo({ id, what, steps, children }: { id: string; what: ReactNode; steps: ReactNode[]; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => (document.removeEventListener("pointerdown", away), document.removeEventListener("keydown", key));
  }, [open]);

  return (
    <section ref={box} className="howto" data-howto={id} aria-label="How this works">
      <button type="button" className="howto-head" aria-expanded={open} title="Help" onClick={() => setOpen(!open)}>
        <CircleHelp size={16} strokeWidth={1.6} aria-hidden="true" />
        <span>Help</span>
      </button>
      {open && (
        <div className="howto-body">
          <h3>What this is</h3>
          <p>{what}</p>
          {steps.length > 0 && (
            <>
              <h3>How to use it</h3>
              <ol>
                {steps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
            </>
          )}
          {children}
        </div>
      )}
    </section>
  );
}
