import { flushSync } from "react-dom";

/** Moves between pages so shared parts (such as the website preview) travel instead of jumping. Instant when motion is off. */
export function withTransition(change: () => void) {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (still || document.hidden || !document.startViewTransition) return change();
  const run = document.startViewTransition(() => flushSync(change));
  // A second click during a transition skips the first one; that is not an error.
  run.ready.catch(() => {});
  run.finished.catch(() => {});
}
