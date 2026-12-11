import { getCurrentWindow } from "@tauri-apps/api/window";
import logo from "./assets/logo.png";
import { useEffect, useState, type FormEvent } from "react";
import Agents from "./features/agents/Agents";
import Assistant from "./features/Assistant";
import Audit from "./features/Audit";
import DevopsPage, { DEVOPS_VIEWS, type DevopsView } from "./features/devops";
import LaunchpadPage, { LAUNCHPAD_VIEWS, type LaunchpadView } from "./features/launchpad";
import EditorArea from "./features/Editor";
import Explorer from "./features/Explorer";
import Git from "./features/Git";
import Search from "./features/Search";
import Settings from "./features/Settings";
import Terminals from "./features/Terminals";
import { api } from "./ipc";
import { isDirty, useStore } from "./store";

type Mode = "forge" | "launchpad";
type View = "explorer" | "search" | "git" | "agents" | "settings" | "audit" | DevopsView | LaunchpadView;
const FORGE_VIEWS: { id: View; label: string }[] = [
  { id: "explorer", label: "Files" },
  { id: "search", label: "Search" },
  { id: "git", label: "Git" },
  { id: "agents", label: "Agents" },
  ...DEVOPS_VIEWS,
];
const SHARED_VIEWS: { id: View; label: string }[] = [
  { id: "settings", label: "Settings" },
  { id: "audit", label: "Audit" },
];
const isDevops = (v: View): v is DevopsView => DEVOPS_VIEWS.some((d) => d.id === v);
const isLaunchpad = (v: View): v is LaunchpadView => LAUNCHPAD_VIEWS.some((d) => d.id === v);

function Dialog() {
  const dialog = useStore((s) => s.dialog);
  const [value, setValue] = useState("");
  useEffect(() => setValue(""), [dialog]);
  if (!dialog) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    dialog.resolve(dialog.input ? value : "ok");
  };
  return (
    <div className="backdrop" onKeyDown={(e) => e.key === "Escape" && dialog.resolve(null)}>
      <form className="dialog" role="dialog" aria-modal="true" onSubmit={submit}>
        <p>{dialog.message}</p>
        {dialog.input && <input autoFocus value={value} onChange={(e) => setValue(e.target.value)} />}
        <div className="actions">
          <button type="button" autoFocus={!dialog.input} onClick={() => dialog.resolve(null)}>
            Cancel
          </button>
          <button className="primary" type="submit">
            {dialog.confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

/** Drag the divider to resize the panel beside it. */
function Splitter({ axis, onDrag }: { axis: "x" | "y"; onDrag: (delta: number) => void }) {
  return (
    <div
      className={`splitter ${axis}`}
      role="separator"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        let last = axis === "x" ? e.clientX : e.clientY;
        const target = e.currentTarget;
        const move = (ev: PointerEvent) => {
          const now = axis === "x" ? ev.clientX : ev.clientY;
          onDrag(now - last);
          last = now;
        };
        const up = () => {
          target.removeEventListener("pointermove", move);
          target.removeEventListener("pointerup", up);
        };
        target.addEventListener("pointermove", move);
        target.addEventListener("pointerup", up);
      }}
    />
  );
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export default function App() {
  const { workspace, git, error, notice, setWorkspace, fail, say, ask, refresh } = useStore();
  const [view, setView] = useState<View>("explorer");
  const [mode, setMode] = useState<Mode>("forge");
  const views = [...(mode === "forge" ? FORGE_VIEWS : LAUNCHPAD_VIEWS), ...SHARED_VIEWS];
  const switchMode = (m: Mode) => {
    setMode(m);
    setView(m === "forge" ? "explorer" : LAUNCHPAD_VIEWS[0].id);
  };
  const [approvals, setApprovals] = useState(0);
  const [side, setSide] = useState(260);
  const [bottom, setBottom] = useState(260);
  const [right, setRight] = useState(340);
  const [showTerminal, setShowTerminal] = useState(true);
  const [showAssistant, setShowAssistant] = useState(true);
  const [theme, setTheme] = useState<"dark" | "light">(() =>
    localStorage.getItem("startit.theme") === "dark" ? "dark" : "light",
  );

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("startit.theme", theme);
  }, [theme]);

  useEffect(() => {
    api.lastWorkspace().then((w) => w && setWorkspace(w), fail);
  }, [setWorkspace, fail]);

  useEffect(() => {
    const onFocus = () => void refresh();
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "`") setShowTerminal((v) => !v);
      else if (e.shiftKey && key === "e") (setMode("forge"), setView("explorer"));
      else if (e.shiftKey && key === "f") (setMode("forge"), setView("search"));
      else if (e.shiftKey && key === "g") (setMode("forge"), setView("git"));
      else if (e.shiftKey && key === "a") setShowAssistant((v) => !v);
      else if (key === "s") {
        const { active, save } = useStore.getState();
        if (active) void save(active);
      } else return;
      e.preventDefault();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("keydown", onKey);
    // Ask before closing the window with unsaved files.
    const closing = getCurrentWindow().onCloseRequested(async (event) => {
      if (!useStore.getState().tabs.some(isDirty)) return;
      event.preventDefault();
      const go = await ask("You have unsaved changes. Quit anyway?", { confirmLabel: "Quit" });
      if (go !== null) await getCurrentWindow().destroy();
    });
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("keydown", onKey);
      void closing.then((off) => off());
    };
  }, [refresh, ask]);

  async function stop() {
    const ok = await ask("Emergency stop: kill every terminal and agent, pause all schedules, reject open approvals and cancel model requests?", {
      confirmLabel: "Stop everything",
    });
    if (ok === null) return;
    try {
      say(`Stopped ${await api.emergencyStop()}`);
      window.dispatchEvent(new Event("startit:stopped"));
    } catch (e) {
      fail(e);
    }
  }

  const page = !["explorer", "search", "git"].includes(view);

  return (
    <div className="app">
      <div className="workbench">
        <nav className="rail">
          <img className="brand" src={logo} width={34} height={34} alt="StartIt" />
          <div className="mode-switch" role="tablist" aria-label="Area">
            {(["forge", "launchpad"] as const).map((m) => (
              <button key={m} role="tab" aria-selected={mode === m} className={mode === m ? "active" : ""} onClick={() => switchMode(m)}>
                {m === "forge" ? "Forge" : "Launchpad"}
              </button>
            ))}
          </div>
          {views.map((v) => (
            <button key={v.id} className={view === v.id ? "active" : ""} onClick={() => setView(v.id)}>
              {v.id === "agents" && approvals > 0 ? `${v.label} (${approvals})` : v.label}
            </button>
          ))}
        </nav>

        {!page && (
          <>
            <aside style={{ width: side }}>
              {view === "explorer" && <Explorer />}
              {view === "search" && <Search key={workspace?.id} />}
              {view === "git" && <Git key={workspace?.id} />}
            </aside>
            <Splitter axis="x" onDrag={(d) => setSide((w) => clamp(w + d, 180, 600))} />
          </>
        )}

        <main>
          {view === "settings" && <Settings />}
          {view === "audit" && <Audit />}
          {isDevops(view) && <DevopsPage view={view} />}
          {isLaunchpad(view) && <LaunchpadPage view={view} />}
          {/* Kept mounted so editor state and terminals survive moving between views. */}
          <div className="center" style={{ display: page ? "none" : "flex" }}>
            <EditorArea theme={theme} />
            {showTerminal && <Splitter axis="y" onDrag={(d) => setBottom((h) => clamp(h - d, 100, 700))} />}
            <section className="bottom" style={{ height: bottom, display: showTerminal ? "flex" : "none" }}>
              <Terminals theme={theme} visible={showTerminal && !page} />
            </section>
          </div>
          {/* Always mounted: it watches for approvals and keeps Bay screens. */}
          <Agents theme={theme} visible={view === "agents"} onPending={setApprovals} />
        </main>

        {showAssistant && <Splitter axis="x" onDrag={(d) => setRight((w) => clamp(w - d, 260, 700))} />}
        <aside className="right" style={{ width: right, display: showAssistant ? "flex" : "none" }}>
          <Assistant />
        </aside>
      </div>

      {error && (
        <div className="error" role="alert">
          <span>{error}</span>
          <button onClick={() => useStore.setState({ error: null })}>Dismiss</button>
        </div>
      )}

      <footer>
        <span>{git?.is_repo ? `⎇ ${git.branch} · ${git.changes.length} changed` : (workspace?.root ?? "No folder")}</span>
        <span className="notice" role="status">
          {notice}
        </span>
        <span className="actions">
          <button onClick={() => setShowTerminal((v) => !v)} title="Ctrl+`">
            Terminal
          </button>
          <button onClick={() => setShowAssistant((v) => !v)} title="Ctrl+Shift+A">
            Assistant
          </button>
          <button onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}>
            {theme === "dark" ? "Light theme" : "Dark theme"}
          </button>
          <button className="stop" onClick={() => void stop()}>
            Emergency stop
          </button>
        </span>
      </footer>
      <Dialog />
    </div>
  );
}
