import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";
import { api, type AgentsState } from "../../ipc";
import { NeedFolder } from "../../components/EmptyState";
import HowTo from "../../components/HowTo";
import { Segments } from "../../components/Tabs";
import { useStore } from "../../store";
import PageBar from "../journey/PageBar";
import Bays from "./Bays";
import Inbox from "./Inbox";
import Safety from "./Safety";
import Schedules from "./Schedules";

type Tab = "helpers" | "inbox" | "scheduled" | "safety";
type Props = { theme: "dark" | "light"; visible: boolean; onPending: (count: number) => void };

const HELP: Record<Tab, { what: string; steps: string[] }> = {
  helpers: {
    what: "A helper is an AI program, such as Claude Code, that works on your project in its own window. A team is a Planner, a few Builders and a Checker working towards one goal.",
    steps: [
      "Pick the AI program. It has to be installed on this computer already.",
      "Say what you want done, then start it. You can also leave that empty and type inside its window.",
      "If a window asks you to sign in or to trust the folder, answer it there yourself.",
    ],
  },
  inbox: {
    what: "Helpers ask you here before they do something risky, such as putting your work online. Their messages to each other are here too.",
    steps: ["Read what the helper wants to do.", "Press Allow or Don’t allow. The helper waits until you answer.", "Write a message to one helper or to all of them."],
  },
  scheduled: {
    what: "Gives a helper an instruction later, or again and again, while StartIt is running.",
    steps: ["Write what it should do.", "Pick when it first runs, and whether it repeats.", "Pause or delete it from the list at any time."],
  },
  safety: {
    what: "Keeps passwords out of your saved versions, and stops two helpers from changing the same file.",
    steps: ["Press “Turn on” once for this project.", "Press “Look now” to search the files you are about to save.", "If a helper stopped but still holds files, press Free."],
  },
};

export default function Agents({ theme, visible, onPending }: Props) {
  const { workspace, fail } = useStore();
  const id = workspace?.id;
  const [tab, setTab] = useState<Tab>("helpers");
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
    <div className="page agents" style={{ display: visible ? "flex" : "none" }}>
      <PageBar title="AI helpers">
        {id && (
          <Segments
            label="AI helpers"
            value={tab}
            onPick={setTab}
            items={[
              { id: "helpers", label: "Helpers" },
              { id: "inbox", label: pending ? `Inbox (${pending})` : "Inbox" },
              { id: "scheduled", label: "Scheduled" },
              { id: "safety", label: "Safety" },
            ]}
          />
        )}
        <HowTo key={tab} id={`agents-${tab}`} {...HELP[tab]} />
      </PageBar>
      {!id ? (
        <div className="panel narrow">
          <NeedFolder what="Helpers work inside a project folder." />
        </div>
      ) : (
        state && (
          <>
            {/* Helper windows stay mounted so they keep their screens. */}
            <div className="agents-tab" style={{ display: tab === "helpers" ? "grid" : "none" }}>
              <Bays key={id} workspaceId={id} bays={state.bays} theme={theme} visible={visible && tab === "helpers"} reload={() => void load().catch(fail)} />
            </div>
            {tab === "inbox" && <Inbox key={id} workspaceId={id} state={state} act={act} />}
            {tab === "scheduled" && <Schedules key={id} workspaceId={id} state={state} act={act} />}
            {tab === "safety" && <Safety key={id} workspaceId={id} state={state} act={act} />}
          </>
        )
      )}
    </div>
  );
}
