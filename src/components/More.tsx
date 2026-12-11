import type { ReactNode } from "react";

/** Anything a person does not need right now waits here, one click away. */
export default function More({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="more">
      <summary>{label}</summary>
      {children}
    </details>
  );
}
