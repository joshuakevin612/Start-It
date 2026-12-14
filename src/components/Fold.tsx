import type { ReactNode } from "react";

/** One line in a list; the rest opens on click. */
export default function Fold({ tag, title, className = "", children }: { tag?: ReactNode; title: ReactNode; className?: string; children: ReactNode }) {
  return (
    <details className={`fold ${className}`}>
      <summary>
        <span className="fold-title">{title}</span>
        {tag}
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}
