import { useId, type ReactNode } from "react";
import { GLOSSARY, type GlossaryKey } from "../lib/glossary";
import "./components.css";

/** A word with a dotted underline that explains itself on hover or keyboard focus. */
export default function Term({ k, tip, children }: { k?: GlossaryKey; tip?: string; children: ReactNode }) {
  const id = useId();
  const text = tip ?? (k ? GLOSSARY[k] : "");
  if (!text) return <>{children}</>;
  return (
    <span className="term" tabIndex={0} aria-describedby={id}>
      {children}
      <span role="tooltip" id={id} className="term-tip">
        {text}
      </span>
    </span>
  );
}
