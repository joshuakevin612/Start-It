import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../../ipc";
import { launchpadApi, type StaleItem } from "../../ipc/launchpad";
import { useStore } from "../../store";
import { staleMessage } from "./lib";

/** Runs one cancellable backend request at a time and reports errors (a user cancel is not an error). */
export function useJob() {
  const fail = useStore((s) => s.fail);
  const [active, setActive] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const run = useCallback(
    async <T,>(action: (requestId: string) => Promise<T>): Promise<T | undefined> => {
      const id = crypto.randomUUID();
      setActive(id);
      try {
        return await action(id);
      } catch (e) {
        if (!String(e).includes("stopped by you")) fail(e);
        return undefined;
      } finally {
        if (alive.current) setActive((cur) => (cur === id ? null : cur));
      }
    },
    [fail],
  );
  const cancel = useCallback(() => {
    if (active) void launchpadApi.cancel(active);
  }, [active]);
  return { busy: active !== null, run, cancel };
}

/** True when at least one model provider is enabled. null while loading. */
export function useHasProvider(): boolean | null {
  const [has, setHas] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    api.providers().then(
      (list) => live && setHas(list.some((p) => p.enabled)),
      () => live && setHas(null),
    );
    return () => {
      live = false;
    };
  }, []);
  return has;
}

export function ProviderNotice() {
  const has = useHasProvider();
  if (has !== false) return null;
  return (
    <p className="lp-notice warn">
      No model provider is set up. Add one in Settings (Forge mode) before using the buttons that write with a model.
    </p>
  );
}

export function StaleBanner({ items, kind, what }: { items: StaleItem[]; kind: StaleItem["kind"]; what: string }) {
  const item = items.find((i) => i.kind === kind);
  if (!item) return null;
  return (
    <p className="lp-banner" role="status">
      {staleMessage(item, what)}
    </p>
  );
}

export function Busy({ busy, cancel, label }: { busy: boolean; cancel: () => void; label: string }) {
  if (!busy) return null;
  return (
    <span className="lp-busy" role="status">
      {label}
      <button type="button" onClick={cancel}>
        Stop
      </button>
    </span>
  );
}

export function List({ items, empty }: { items: string[]; empty?: string }) {
  if (!items.length) return empty ? <p className="hint">{empty}</p> : null;
  return (
    <ul className="lp-list">
      {items.map((t, i) => (
        <li key={i}>{t}</li>
      ))}
    </ul>
  );
}

export function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="lp-section">
      <div className="lp-section-head">
        <h2>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}
