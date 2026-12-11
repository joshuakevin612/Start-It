import More from "../../components/More";
// Phase 4 pages: Venture (Spark Session + brief), War Room, Cofounder, Moodboard, Landing page, Leads.
import { useEffect, type ReactNode } from "react";
import EmptyState from "../../components/EmptyState";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import { useCodeMode } from "../../nav";
import { launchpadApi } from "../../ipc/launchpad";
import { useStore } from "../../store";
import Cofounder from "./Cofounder";
import Landing from "./Landing";
import Leads from "./Leads";
import Moodboard from "./Moodboard";
import { useLaunchpad, useSelected } from "./state";
import Share from "./Share";
import { StepHeader, StepNext } from "../journey/StepFrame";
import Testimonials from "./Testimonials";
import VenturePage from "./Venture";
import WarRoom from "./WarRoom";
import "./launchpad.css";

export type LaunchpadView = "venture" | "warroom" | "cofounder" | "moodboard" | "landing" | "leads" | "testimonials" | "share";
export const LAUNCHPAD_VIEWS: { id: LaunchpadView; label: string }[] = [
  { id: "share", label: "Share" },
  { id: "venture", label: "Describe your idea" },
  { id: "warroom", label: "Test your idea" },
  { id: "cofounder", label: "Ask for advice" },
  { id: "moodboard", label: "Choose a look" },
  { id: "landing", label: "Landing" },
  { id: "leads", label: "Talk to people" },
  { id: "testimonials", label: "Testimonials" },
];

function Picker({ manage }: { manage: boolean }) {
  const { ventures, selectedId, select, load } = useLaunchpad();
  const { ask, fail, say, workspace } = useStore();
  const venture = useSelected();
  const codeMode = useCodeMode((c) => c.on);

  async function create() {
    const name = await ask("What is your idea or business called? A working name is fine; you can rename it later.", { input: true, confirmLabel: "Save idea" });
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
    const name = await ask(`New name for "${venture.name}"`, { input: true, confirmLabel: "Rename idea" });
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
      { confirmLabel: "Delete this idea and everything in it" },
    );
    if (ok === null) return;
    await launchpadApi.deleteVenture(venture.id).then(async () => {
      await load();
      say("Idea deleted");
    }, fail);
  }

  return (
    <div className="lp-picker">
      {ventures.length > 1 && (
      <label>
        <span>
          Your <Term k="venture">idea</Term>
        </span>
        <select value={selectedId ?? ""} onChange={(e) => select(e.target.value || null)} disabled={!ventures.length}>
          {!ventures.length && <option value="">None yet: click New idea</option>}
          {ventures.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>
      </label>
      )}
      {manage && (
      <More label="Manage ideas">
      <div className="actions">
        <button onClick={() => void create()}>New idea</button>
        <button disabled={!venture} onClick={() => void rename()}>
          Rename
        </button>
        {codeMode && (
        <button
          disabled={!venture || (!venture.workspace_id && !workspace)}
          title={workspace ? `Project folder: ${workspace.root}. Connecting it lets this venture and your code know about each other.` : "Open a project folder in Forge first"}
          onClick={() => void link()}
        >
          {venture?.workspace_id ? "Disconnect project folder" : "Connect open project folder"}
        </button>
        )}
        <button disabled={!venture} onClick={() => void remove()}>
          Delete idea
        </button>
      </div>
      </More>
      )}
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
    const name = await ask("What is your idea or business called? A working name is fine; you can rename it later.", { input: true, confirmLabel: "Save idea" });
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
        <h2>First, give your idea a name</h2>
        <HowTo
          id={`launchpad-${view}`}
          what="StartIt keeps everything for one idea together: the write-up, the review, the web page and the people who sign up."
          steps={["Click “New idea” and type a working name.", "Then tell StartIt about the idea in your own words."]}
        />
        <EmptyState action="Name your idea" onAction={() => void createFirst()}>
          A working name is enough. You can change it later.
        </EmptyState>
      </div>
    );
  else if (view === "venture") body = <VenturePage key={venture.id} venture={venture} />;
  else if (view === "warroom") body = <WarRoom key={venture.id} venture={venture} />;
  else if (view === "cofounder") body = <Cofounder key={venture.id} venture={venture} />;
  else if (view === "moodboard") body = <Moodboard key={venture.id} />;
  else if (view === "landing") body = <Landing key={venture.id} venture={venture} />;
  else if (view === "testimonials") body = <Testimonials key={venture.id} venture={venture} />;
  else if (view === "share") body = <Share key={venture.id} venture={venture} />;
  else body = <Leads key={venture.id} venture={venture} />;

  return (
    <div className="page lp">
      {venture && <StepHeader view={view} />}
      <Picker manage={view === "venture"} />
      {body}
      {venture && <StepNext view={view} />}
    </div>
  );
}
