import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "../../store";

/** Load data now and again every `ms` (null: only now). Poll failures stay quiet; the first one is shown. */
export function usePoll<T>(load: () => Promise<T>, ms: number | null) {
  const fail = useStore((s) => s.fail);
  const [data, setData] = useState<T | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const reload = useCallback(async () => {
    setData(await loadRef.current());
  }, []);
  useEffect(() => {
    let first = true;
    const tick = () =>
      reload().catch((e) => {
        if (first) fail(e);
        first = false;
      });
    void tick();
    if (ms === null) return;
    const timer = window.setInterval(tick, ms);
    return () => window.clearInterval(timer);
  }, [reload, ms, fail]);
  return { data, reload };
}

/** Run an action, show a failure, then refresh. Resolves to whether it worked. */
export function useAct(reload: () => Promise<unknown>) {
  const fail = useStore((s) => s.fail);
  return useCallback(
    async (action: () => Promise<unknown>) => {
      let ok = true;
      try {
        await action();
      } catch (e) {
        ok = false;
        fail(e);
      }
      await reload().catch(() => {});
      return ok;
    },
    [reload, fail],
  );
}

export const copy = (text: string, say: (m: string) => void) =>
  navigator.clipboard.writeText(text).then(
    () => say("Copied"),
    () => say("Could not copy; select the text and press Ctrl+C"),
  );
