import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";
import { api, type AgentsState } from "../../ipc";
import { NeedFolder } from "../../components/EmptyState";
import HowTo from "../../components/HowTo";
import { useStore } from "../../store";
import Bays from "./Bays";
import Inbox from "./Inbox";
import Schedules from "./Schedules";
import Squad from "./Squad";

const TABS = ["Bays", "Squad", "Inbox", "Schedules"] as const;
type Tab = (typeof TABS)[number];
const TAB_HINTS: Record<Tab, string> = {
  Bays: "Windows where AI helpers work",
  Squad: "A team of helpers, with tasks, tests and file locks",
  Inbox: "Requests waiting for your yes or no, and messages between helpers",
  Schedules: "Instructions StartIt runs for you later",
};

type Props = { theme: "dark" | "light"; visible: boolean; onPending: (count: number) => void };

export default function Agents({ theme, visible, onPending }: Props) {
  const { workspace, fail } = useStore();
  const id = workspace?.id;
  const [tab, setTab] = useState<Tab>("Bays");
  const [loaded, setLoaded] = useState<{ id: string; state: AgentsState } | null>(null);
  const state = loaded && loaded.id === id ? loaded.state : null;

  // Agents and schedules change things on their own, so the view polls.
  const load = useCallback(async () => {
    if (!id) return;
    const next = await api.agentsState(id);
    setLoaded({ id, state: next });
    onPending(next.approvals.filter((a) => a.status === "pending").length);
  }, [id, onPending]);

  useEffect(() => {
    onPending(0);
    const reload = () => void load().catch(() => {});
    void load().catch(fail);
    const timer = window.setInterval(reload, 1500);
    const exited = listen("pty://exited", reload);
    window.addEventListener("startit:stopped", reload);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("startit:stopped", reload);
      void exited.then((off) => off());
    };
  }, [load, fail, onPending]);

  const act = useCallback(
    async (action: () => Promise<unknown>) => {
      let ok = true;
      try {
        await action();
      } catch (e) {
        ok = false;
        fail(e);
      }
      await load().catch(fail);
      return ok;
    },
    [load, fail],
  );

  const pending = state?.approvals.filter((a) => a.status === "pending").length ?? 0;

  return (
    <div className="agents" style={{ display: visible ? "flex" : "none" }}>
      {!id || !state ? (
        id ? (
          <p className="hint pad">Loading…</p>
        ) : (
          <div className="pad">
            <HowTo
              id="agents"
              what="Agents are AI helpers that work on your project by themselves, each in its own window. This page is where you start them and watch them."
              steps={["Open a project folder first (they work inside it).", "Then come back here and click “Open a Bay” to start your first helper."]}
            />
            <NeedFolder what="Agents need a project to work on." />
          </div>
        )
      ) : (
        <>
          <div className="tabs">
            {TABS.map((t) => (
              <div key={t} className={`tab${t === tab ? " active" : ""}`}>
                <button title={TAB_HINTS[t]} onClick={() => setTab(t)}>
                  {t === "Inbox" && pending ? `Inbox (${pending})` : t}
                </button>
              </div>
            ))}
          </div>
          {/* Bays stay mounted so their terminals keep their screens. */}
          <div className="agents-tab" style={{ display: tab === "Bays" ? "flex" : "none" }}>
            <Bays
              key={id}
              workspaceId={id}
              bays={state.bays}
              theme={theme}
              visible={visible && tab === "Bays"}
              reload={() => void load().catch(fail)}
            />
          </div>
          {tab === "Squad" && <Squad key={id} workspaceId={id} state={state} act={act} />}
          {tab === "Inbox" && <Inbox key={id} workspaceId={id} state={state} act={act} />}
          {tab === "Schedules" && <Schedules key={id} workspaceId={id} state={state} act={act} />}
        </>
      )}
    </div>
  );
}
