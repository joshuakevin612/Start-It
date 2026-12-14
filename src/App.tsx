import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import logo from "./assets/logo.png";
import Starfield from "./Starfield";
import Loader from "./Loader";
import Jump from "./components/Jump";
import Buddy from "./Buddy";
import Where from "./Where";
import { useEffect, useState, type FormEvent } from "react";
import Agents from "./features/agents/Agents";
import Assistant from "./features/Assistant";
import Audit from "./features/Audit";
import DevopsPage, { DEVOPS_VIEWS, type DevopsView } from "./features/devops";
import LaunchpadPage, { LAUNCHPAD_VIEWS, type LaunchpadView } from "./features/launchpad";
import EditorArea from "./features/Editor";
import Explorer from "./features/Explorer";
import ErrorLine from "./components/ErrorLine";
import Git from "./features/Git";
import Keys from "./features/Keys";
import Search from "./features/Search";
import Settings from "./features/Settings";
import Home from "./features/journey/Home";
import PathRail from "./features/journey/PathRail";
import { useJourneyWatch } from "./features/journey/useJourney";
import Terminals from "./features/Terminals";
import { api } from "./ipc";
import { GOTO_EVENT, useCodeMode } from "./nav";
import { isDirty, useStore } from "./store";

type Mode = "forge" | "launchpad";
type View = "start" | "explorer" | "search" | "git" | "agents" | "keys" | "settings" | "audit" | DevopsView | LaunchpadView;
const FORGE_VIEWS: { id: View; label: string }[] = [
  { id: "explorer", label: "Files" },
  { id: "search", label: "Search" },
  { id: "git", label: "Git" },
  { id: "agents", label: "Agents" },
  ...DEVOPS_VIEWS,
];
const START_VIEW: { id: View; label: string } = { id: "start", label: "Home" };
/** Where Ctrl+K can take you, by the names on screen. */
const PLACES = [
  { id: "start", label: "Home" },
  { id: "venture", label: "Describe your idea" },
  { id: "warroom", label: "Test your idea" },
  { id: "landing", label: "Put your page online" },
  { id: "moodboard", label: "Choose a look" },
  { id: "share", label: "Share your page" },
  { id: "leads", label: "Talk to people" },
  { id: "testimonials", label: "Kind words" },
  { id: "cofounder", label: "Ask for advice" },
  { id: "keys", label: "Keys and accounts" },
  { id: "settings", label: "Settings" },
];
/** Plain explanations shown when you hover a button on the left bar. */
const RAIL_HINTS: Record<string, string> = {
  start: "Where you are and what to do next",
  explorer: "Browse and edit the files of your project",
  search: "Find words inside your project's files",
  git: "Saved versions of your project (Git)",
  agents: "AI helpers that work on your project: windows, teams, approvals and schedules",
  board: "Your to-do board for the project",
  dashboard: "Numbers about your project, counted from real activity",
  tests: "Check that your project still works",
  deploy: "Put your website on the internet with Vercel",
  shiplog: "Turn what you built into a post for LinkedIn",
  keys: "Add the keys and accounts StartIt needs",
  settings: "Options for how StartIt runs",
  audit: "A permanent record of everything StartIt did",
};
const SHARED_VIEWS: { id: View; label: string }[] = [
  { id: "keys", label: "Keys" },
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
  const [view, setView] = useState<View>("start");
  const [picked, setMode] = useState<Mode>("launchpad");
  const codeMode = useCodeMode((s) => s.on);
  // Without "I write code" there is only the guided path.
  const mode: Mode = codeMode ? picked : "launchpad";
  const forgeViews = [START_VIEW, ...FORGE_VIEWS, ...SHARED_VIEWS];
  const switchMode = (m: Mode) => {
    setMode(m);
    setView(m === "forge" ? "explorer" : "start");
  };
  useJourneyWatch(view);
  const [approvals, setApprovals] = useState(0);
  const [side, setSide] = useState(260);
  const [bottom, setBottom] = useState(260);
  const [right, setRight] = useState(340);
  const [showTerminal, setShowTerminal] = useState(true);
  const [showAssistant, setShowAssistant] = useState(true);
  const [theme, setTheme] = useState<"dark" | "light">(() =>
    localStorage.getItem("startit.theme") === "light" ? "light" : "dark",
  );

  // Other pages ask to be taken somewhere (for example to the Keys page) with goTo().
  useEffect(() => {
    const go = (e: Event) => {
      const target = (e as CustomEvent<string>).detail as View;
      if (target === "start" || target === "keys" || target === "settings" || target === "audit") setView(target);
      else if (isLaunchpad(target)) (setMode("launchpad"), setView(target));
      else if (!useCodeMode.getState().on) return;
      else if (isDevops(target) || ["explorer", "search", "git", "agents"].includes(target)) (setMode("forge"), setView(target));
    };
    window.addEventListener(GOTO_EVENT, go);
    return () => window.removeEventListener(GOTO_EVENT, go);
  }, []);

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
      if (!useCodeMode.getState().on && e.key.toLowerCase() !== "s") return;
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
    // Closing hides to the tray (nothing is lost). A real quit asks first when there are unsaved files.
    const confirmQuit = async () => {
      if (useStore.getState().tabs.some(isDirty)) {
        const go = await ask("Some files have changes you have not saved. If you quit now, those changes are lost. Quit anyway?", { confirmLabel: "Quit and lose changes" });
        if (go === null) return;
      }
      await api.quitApp();
    };
    const closing = getCurrentWindow().onCloseRequested(async (event) => {
      event.preventDefault();
      if (await api.closeToTray().catch(() => false)) await api.hideWindow();
      else await confirmQuit();
    });
    const quitAsked = listen("app://quit-requested", () => void confirmQuit());
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("keydown", onKey);
      void closing.then((off) => off());
      void quitAsked.then((off) => off());
    };
  }, [refresh, ask]);

  async function stop() {
    const ok = await ask("Stop everything now? This closes every terminal and AI helper, pauses all schedules, says no to every request waiting for approval and cancels any AI request in progress. Your files and saved work are not touched.", {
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

  const page = mode !== "forge" || !["explorer", "search", "git"].includes(view);

  return (
    <>
    <Starfield />
    <Loader />
    <Jump places={codeMode ? [...PLACES, ...FORGE_VIEWS, { id: "audit", label: "Audit" }] : PLACES} />
    <div className="app">
      <div className="workbench">
        <nav className={mode === "forge" ? "rail code-rail path-rail" : "rail path-rail"}>
          <img className="brand" src={logo} width={34} height={34} alt="StartIt" />
          {codeMode && (
            <label className="switch-line rail-switch" title="Switch between the business side and the coding tools">
              <input type="checkbox" role="switch" className="switch" checked={mode === "forge"} onChange={(e) => switchMode(e.target.checked ? "forge" : "launchpad")} />
              <span className="switch-text">Developer mode</span>
            </label>
          )}
          {mode === "forge" && <p className="rail-label">Developer area</p>}
          {mode === "forge" ? (
            forgeViews.map((v) => (
              <button key={v.id} className={view === v.id ? "active" : ""} title={RAIL_HINTS[v.id]} onClick={() => setView(v.id)}>
                {v.id === "agents" && approvals > 0 ? `${v.label} (${approvals})` : v.label}
              </button>
            ))
          ) : (
            <PathRail view={view} go={(v) => setView(v as View)} />
          )}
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
          {view === "start" && <Home />}
          {view === "keys" && <Keys />}
          {view === "settings" && <Settings />}
          {view === "audit" && <Audit />}
          {isDevops(view) && <DevopsPage view={view} />}
          {isLaunchpad(view) && <LaunchpadPage view={view} />}
          {/* Kept mounted so editor state and terminals survive moving between views. */}
          {codeMode && (
          <div className="center" style={{ display: page ? "none" : "flex" }}>
            <EditorArea theme={theme} />
            {showTerminal && <Splitter axis="y" onDrag={(d) => setBottom((h) => clamp(h - d, 100, 700))} />}
            <section className="bottom" style={{ height: bottom, display: showTerminal ? "flex" : "none" }}>
              <Terminals theme={theme} visible={showTerminal && !page} />
            </section>
          </div>
          )}
          {/* Mounted whenever coding tools are on: it watches for approvals and keeps Bay screens. */}
          {codeMode && <Agents theme={theme} visible={view === "agents"} onPending={setApprovals} />}
        </main>

        {mode === "forge" && showAssistant && <Splitter axis="x" onDrag={(d) => setRight((w) => clamp(w - d, 260, 700))} />}
        {codeMode && (
          <aside className="right" style={{ width: right, display: mode === "forge" && showAssistant ? "flex" : "none" }}>
            <Assistant />
          </aside>
        )}
      </div>

      {error && (
        <div className="error" role="alert">
          <ErrorLine error={error} />
          <button onClick={() => useStore.setState({ error: null })}>Close this message</button>
        </div>
      )}

      <footer>
        <span>{mode !== "forge" ? <Where view={view} /> : git?.is_repo ? `Branch ${git.branch} · ${git.changes.length} file${git.changes.length === 1 ? "" : "s"} changed since the last save` : (workspace?.root ?? "No project folder open")}</span>
        <span className="notice" role="status">
          {notice}
        </span>
        <span className="actions">
          <span className="hint" title="Press Ctrl and K to jump to any page">Ctrl+K to jump</span>
          {mode === "forge" && (
          <>
          <button onClick={() => setShowTerminal((v) => !v)} title="Show or hide the terminal, a text window for typing commands (Ctrl+`)">
            Terminal
          </button>
          <button onClick={() => setShowAssistant((v) => !v)} title="Show or hide the Assistant, an AI you can ask about your files (Ctrl+Shift+A)">
            Assistant
          </button>
          </>
          )}
          <button onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}>
            {theme === "dark" ? "Light theme" : "Dark theme"}
          </button>
          <button className="stop" title="Stops everything the AI is doing right away" onClick={() => void stop()}>
            {mode === "forge" ? "Emergency stop" : "Stop the AI"}
          </button>
        </span>
      </footer>
      <Dialog />
    </div>
    {mode !== "forge" && <Buddy />}
    </>
  );
}
