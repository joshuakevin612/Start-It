// Phase 4 pages: Venture (Spark Session + brief), War Room, Cofounder, Moodboard, Landing page, Leads.
import { useEffect, type ReactNode } from "react";
import { launchpadApi } from "../../ipc/launchpad";
import { useStore } from "../../store";
import Cofounder from "./Cofounder";
import Landing from "./Landing";
import Leads from "./Leads";
import Moodboard from "./Moodboard";
import { useLaunchpad, useSelected } from "./state";
import VenturePage from "./Venture";
import WarRoom from "./WarRoom";
import "./launchpad.css";

export type LaunchpadView = "venture" | "warroom" | "cofounder" | "moodboard" | "landing" | "leads";
export const LAUNCHPAD_VIEWS: { id: LaunchpadView; label: string }[] = [
  { id: "venture", label: "Venture" },
  { id: "warroom", label: "War Room" },
  { id: "cofounder", label: "Cofounder" },
  { id: "moodboard", label: "Moodboard" },
  { id: "landing", label: "Landing" },
  { id: "leads", label: "Leads" },
];

function Picker() {
  const { ventures, selectedId, select, load } = useLaunchpad();
  const { ask, fail, say, workspace } = useStore();
  const venture = useSelected();

  async function create() {
    const name = await ask("Name of the new venture", { input: true, confirmLabel: "Create" });
    if (!name?.trim()) return;
    try {
      const v = await launchpadApi.createVenture(name, null);
      await load();
      select(v.id);
    } catch (e) {
      fail(e);
    }
  }
  async function rename() {
    if (!venture) return;
    const name = await ask(`New name for "${venture.name}"`, { input: true, confirmLabel: "Rename" });
    if (!name?.trim()) return;
    await launchpadApi.renameVenture(venture.id, name).then(load, fail);
  }
  async function link() {
    if (!venture) return;
    const next = venture.workspace_id ? null : (workspace?.id ?? null);
    await launchpadApi.linkWorkspace(venture.id, next).then(() => {
      say(next ? "Linked to the open folder" : "Folder unlinked");
      return load();
    }, fail);
  }
  async function remove() {
    if (!venture) return;
    const ok = await ask(
      `Delete "${venture.name}" and everything built for it: brief history, interview, War Room reports, Cofounder chat, landing page and leads? This cannot be undone.`,
      { confirmLabel: "Delete venture" },
    );
    if (ok === null) return;
    await launchpadApi.deleteVenture(venture.id).then(async () => {
      await load();
      say("Venture deleted");
    }, fail);
  }

  return (
    <div className="lp-picker">
      <label>
        Venture
        <select value={selectedId ?? ""} onChange={(e) => select(e.target.value || null)} disabled={!ventures.length}>
          {!ventures.length && <option value="">None yet</option>}
          {ventures.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>
      </label>
      <div className="actions">
        <button onClick={() => void create()}>New</button>
        <button disabled={!venture} onClick={() => void rename()}>
          Rename
        </button>
        <button
          disabled={!venture || (!venture.workspace_id && !workspace)}
          title={workspace ? `Open folder: ${workspace.root}` : "Open a folder in Forge first"}
          onClick={() => void link()}
        >
          {venture?.workspace_id ? "Unlink folder" : "Link open folder"}
        </button>
        <button disabled={!venture} onClick={() => void remove()}>
          Delete
        </button>
      </div>
    </div>
  );
}

export default function LaunchpadPage({ view }: { view: LaunchpadView }) {
  const { loaded, load } = useLaunchpad();
  const fail = useStore((s) => s.fail);
  const venture = useSelected();
  useEffect(() => {
    load().catch(fail);
  }, [load, fail]);

  let body: ReactNode;
  if (!loaded) body = <p className="hint">Loading…</p>;
  else if (!venture)
    body = (
      <div className="lp-empty">
        <h2>Start a venture</h2>
        <p className="hint">
          A venture holds your founder brief and everything built from it. Create one, then tell the Spark Session your
          idea.
        </p>
      </div>
    );
  else if (view === "venture") body = <VenturePage key={venture.id} venture={venture} />;
  else if (view === "warroom") body = <WarRoom key={venture.id} venture={venture} />;
  else if (view === "cofounder") body = <Cofounder key={venture.id} venture={venture} />;
  else if (view === "moodboard") body = <Moodboard key={venture.id} />;
  else if (view === "landing") body = <Landing key={venture.id} venture={venture} />;
  else body = <Leads key={venture.id} venture={venture} />;

  return (
    <div className="page lp">
      <Picker />
      {body}
    </div>
  );
}
