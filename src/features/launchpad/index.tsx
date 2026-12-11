// Phase 4 pages: Venture (Spark Session + brief), War Room, Cofounder, Moodboard, Landing page, Leads.
import { useEffect, type ReactNode } from "react";
import EmptyState from "../../components/EmptyState";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import { launchpadApi } from "../../ipc/launchpad";
import { useStore } from "../../store";
import Cofounder from "./Cofounder";
import Landing from "./Landing";
import Leads from "./Leads";
import Moodboard from "./Moodboard";
import { useLaunchpad, useSelected } from "./state";
import Testimonials from "./Testimonials";
import VenturePage from "./Venture";
import WarRoom from "./WarRoom";
import "./launchpad.css";

export type LaunchpadView = "venture" | "warroom" | "cofounder" | "moodboard" | "landing" | "leads" | "testimonials";
export const LAUNCHPAD_VIEWS: { id: LaunchpadView; label: string }[] = [
  { id: "venture", label: "Venture" },
  { id: "warroom", label: "War Room" },
  { id: "cofounder", label: "Cofounder" },
  { id: "moodboard", label: "Moodboard" },
  { id: "landing", label: "Landing" },
  { id: "leads", label: "Leads" },
  { id: "testimonials", label: "Testimonials" },
];

function Picker() {
  const { ventures, selectedId, select, load } = useLaunchpad();
  const { ask, fail, say, workspace } = useStore();
  const venture = useSelected();

  async function create() {
    const name = await ask("What is your idea or business called? A working name is fine; you can rename it later.", { input: true, confirmLabel: "Create venture" });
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
    const name = await ask(`New name for "${venture.name}"`, { input: true, confirmLabel: "Rename venture" });
    if (!name?.trim()) return;
    await launchpadApi.renameVenture(venture.id, name).then(load, fail);
  }
  async function link() {
    if (!venture) return;
    const next = venture.workspace_id ? null : (workspace?.id ?? null);
    await launchpadApi.linkWorkspace(venture.id, next).then(() => {
      say(next ? "Connected to the open project folder" : "Disconnected from the project folder");
      return load();
    }, fail);
  }
  async function remove() {
    if (!venture) return;
    const ok = await ask(
      `Delete "${venture.name}" and everything built for it: your brief and its history, the interview, War Room reports, Cofounder chat, landing page and collected leads? This cannot be undone. A page already published stays online until you remove it on Vercel.`,
      { confirmLabel: "Delete venture and everything in it" },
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
        <span>
          <Term k="venture">Venture</Term> (your idea)
        </span>
        <select value={selectedId ?? ""} onChange={(e) => select(e.target.value || null)} disabled={!ventures.length}>
          {!ventures.length && <option value="">None yet: click New venture</option>}
          {ventures.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>
      </label>
      <div className="actions">
        <button onClick={() => void create()}>New venture</button>
        <button disabled={!venture} onClick={() => void rename()}>
          Rename
        </button>
        <button
          disabled={!venture || (!venture.workspace_id && !workspace)}
          title={workspace ? `Project folder: ${workspace.root}. Connecting it lets this venture and your code know about each other.` : "Open a project folder in Forge first"}
          onClick={() => void link()}
        >
          {venture?.workspace_id ? "Disconnect project folder" : "Connect open project folder"}
        </button>
        <button disabled={!venture} onClick={() => void remove()}>
          Delete venture
        </button>
      </div>
    </div>
  );
}

export default function LaunchpadPage({ view }: { view: LaunchpadView }) {
  const { loaded, load } = useLaunchpad();
  const fail = useStore((s) => s.fail);
  const venture = useSelected();
  const { select } = useLaunchpad();
  const { ask } = useStore();
  useEffect(() => {
    load().catch(fail);
  }, [load, fail]);

  async function createFirst() {
    const name = await ask("What is your idea or business called? A working name is fine; you can rename it later.", { input: true, confirmLabel: "Create venture" });
    if (!name?.trim()) return;
    try {
      const v = await launchpadApi.createVenture(name, null);
      await load();
      select(v.id);
    } catch (e) {
      fail(e);
    }
  }

  let body: ReactNode;
  if (!loaded) body = <p className="hint">Loading…</p>;
  else if (!venture)
    body = (
      <div className="lp-empty">
        <h2>Start a venture</h2>
        <HowTo
          id={`launchpad-${view}`}
          what="Launchpad is where you shape the business side: describe your idea, have it reviewed, write a landing page, put it online and collect emails. It all starts with a venture, which is one idea and everything built for it."
          steps={["Click “New venture” and type a working name.", "Then open Venture in the left bar and tell the Spark Session about your idea."]}
        />
        <EmptyState action="Create your first venture" onAction={() => void createFirst()}>
          You have no venture yet. Create one to unlock every page in Launchpad.
        </EmptyState>
      </div>
    );
  else if (view === "venture") body = <VenturePage key={venture.id} venture={venture} />;
  else if (view === "warroom") body = <WarRoom key={venture.id} venture={venture} />;
  else if (view === "cofounder") body = <Cofounder key={venture.id} venture={venture} />;
  else if (view === "moodboard") body = <Moodboard key={venture.id} />;
  else if (view === "landing") body = <Landing key={venture.id} venture={venture} />;
  else if (view === "testimonials") body = <Testimonials key={venture.id} venture={venture} />;
  else body = <Leads key={venture.id} venture={venture} />;

  return (
    <div className="page lp">
      <Picker />
      {body}
    </div>
  );
}
