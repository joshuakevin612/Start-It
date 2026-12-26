import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AppWindow, Bot, ChartNoAxesColumn, CircleCheck, Files, History, House, KeyRound, ListTodo, Moon, OctagonX, PenLine, ScrollText, Search as Lens, Settings as Gear, Sun, type LucideIcon } from "lucide-react";
import Jump from "./components/Jump";
import { useEffect, useRef, useState, type FormEvent } from "react";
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
import { withTransition } from "./lib/transition";
import { GOTO_EVENT, useCodeMode, type Goto } from "./nav";
import { isDirty, useStore } from "./store";

type Mode = "forge" | "launchpad";
type View = "start" | "explorer" | "search" | "git" | "agents" | "keys" | "settings" | "audit" | DevopsView | LaunchpadView;
const FORGE_VIEWS: { id: View; label: string }[] = [
  { id: "explorer", label: "Files" },
  { id: "search", label: "Search" },
  { id: "git", label: "Saved versions" },
  { id: "agents", label: "AI helpers" },
  ...DEVOPS_VIEWS,
];
const START_VIEW: { id: View; label: string } = { id: "start", label: "Home" };
/** Where Ctrl+K can take you, by the names on screen. */
const PLACES = [
  { id: "start", label: "Home" },
  { id: "venture", label: "Idea" },
  { id: "warroom", label: "Review" },
  { id: "landing", label: "Website" },
  { id: "moodboard", label: "Design" },
  { id: "share", label: "Share" },
  { id: "leads", label: "People" },
  { id: "testimonials", label: "Customer quotes" },
  { id: "cofounder", label: "Advice" },
  { id: "keys", label: "Keys" },
  { id: "settings", label: "Settings" },
];
/** The menu of the coding tools, in groups: your files, the work, telling the world, the app itself. */
const FORGE_ICONS: Record<string, LucideIcon> = {
  start: House, explorer: Files, search: Lens, git: History, agents: Bot, board: ListTodo, dashboard: ChartNoAxesColumn, tests: CircleCheck,
  deploy: AppWindow, shiplog: PenLine, keys: KeyRound, settings: Gear, audit: ScrollText,
};
const GROUP_STARTS = new Set(["explorer", "agents", "deploy", "keys"]);
/** Plain explanations shown when you hover a button on the left bar. */
const RAIL_HINTS: Record<string, string> = {
  start: "Where you are and what to do next",
  explorer: "Browse and edit the files of your project",
  search: "Find words inside your project's files",
  git: "Save your project at this moment, and see earlier versions",
  agents: "AI programs that work on your project for you",
  board: "What still has to happen in this project",
  dashboard: "How the project is going",
  tests: "Find out if your project still works",
  deploy: "Your websites and each time they were published",
  shiplog: "Write a LinkedIn post about what you built",
  keys: "Connect your AI and other accounts",
  settings: "How StartIt runs",
  audit: "Everything StartIt and your helpers did",
};
const SHARED_VIEWS: { id: View; label: string }[] = [
  { id: "keys", label: "Keys" },
  { id: "settings", label: "Settings" },
  { id: "audit", label: "Activity" },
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
  const [view, show] = useState<View>("start");
  // The page animation starts a moment after the click, so it always goes to the page asked for last.
  const wanted = useRef<View>(view);
  /** Business pages glide into each other; the coding tools switch at once. */
  const setView = (next: View, instant = false) => {
    wanted.current = next;
    if (instant || mode === "forge") show(next);
    else withTransition(() => show(wanted.current));
  };
  const [picked, setMode] = useState<Mode>("launchpad");
  const codeMode = useCodeMode((s) => s.on);
  // Without "I write code" there is only the guided path.
  const mode: Mode = codeMode ? picked : "launchpad";
  const forgeViews = [START_VIEW, ...FORGE_VIEWS, ...SHARED_VIEWS];
  const switchMode = (m: Mode) => {
    setMode(m);
    setView(m === "forge" ? "explorer" : "start", true);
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
      const detail = (e as CustomEvent<Goto>).detail;
      const target = (typeof detail === "string" ? detail : detail.view) as View;
      const instant = typeof detail !== "string" || !(isLaunchpad(target) || ["start", "keys", "settings"].includes(target));
      const setView = (next: View) => {
        wanted.current = next;
        if (instant) show(next);
        else withTransition(() => show(wanted.current));
      };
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
    const ok = await ask("Stop everything now? Every AI helper, terminal and AI request stops, schedules are paused, and helpers waiting for your answer get a no. Your files stay as they are.", {
      confirmLabel: "Stop everything",
    });
    if (ok === null) return;
    try {
      await api.emergencyStop();
      say("Everything is stopped");
      window.dispatchEvent(new Event("startit:stopped"));
    } catch (e) {
      fail(e);
    }
  }

  const page = mode !== "forge" || !["explorer", "search", "git"].includes(view);

  const themeButton = (
    <button title={theme === "dark" ? "Light theme" : "Dark theme"} aria-label={theme === "dark" ? "Light theme" : "Dark theme"} onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}>
      {theme === "dark" ? <Sun size={17} strokeWidth={1.6} /> : <Moon size={17} strokeWidth={1.6} />}
    </button>
  );
  const stopButton = (label: string) => (
    <button className="stop" title="Stops everything the AI is doing right away" onClick={() => void stop()}>
      <OctagonX size={17} strokeWidth={1.6} aria-hidden="true" />
      <span>{label}</span>
    </button>
  );

  return (
    <>
    <Jump places={codeMode ? [...PLACES, ...FORGE_VIEWS, { id: "audit", label: "Activity" }] : PLACES} />
    <div className="app">
      <div className="workbench">
        <nav className={mode === "forge" ? "rail code-rail" : "rail path-rail"}>
          <div className="brand">StartIt</div>
          {codeMode && (
            <label className="switch-line rail-switch" title="Switch between the business side and the coding tools">
              <input type="checkbox" role="switch" className="switch" checked={mode === "forge"} onChange={(e) => switchMode(e.target.checked ? "forge" : "launchpad")} />
              <span className="switch-text">Developer mode</span>
            </label>
          )}
          {mode === "forge" ? (
            forgeViews.map((v) => {
              const Icon = FORGE_ICONS[v.id];
              return (
                <button key={v.id} className={view === v.id ? "active" : ""} data-group={GROUP_STARTS.has(v.id) || undefined} aria-current={view === v.id ? "page" : undefined} title={RAIL_HINTS[v.id]} onClick={() => setView(v.id)}>
                  <Icon size={17} strokeWidth={1.6} aria-hidden="true" />
                  <span>{v.id === "agents" && approvals > 0 ? `${v.label} (${approvals})` : v.label}</span>
                </button>
              );
            })
          ) : (
            <>
              <PathRail view={view} go={(v) => setView(v as View)} />
              <div className="rail-end">
                <button className={view === "keys" ? "active" : ""} onClick={() => setView("keys")}>
                  <KeyRound size={17} strokeWidth={1.6} aria-hidden="true" />
                  <span>Keys</span>
                </button>
                <button className={view === "settings" ? "active" : ""} onClick={() => setView("settings")}>
                  <Gear size={17} strokeWidth={1.6} aria-hidden="true" />
                  <span>Settings</span>
                </button>
                <div className="rail-row">
                  {stopButton("Stop the AI")}
                  {themeButton}
                </div>
              </div>
            </>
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

        {!page && showAssistant && <Splitter axis="x" onDrag={(d) => setRight((w) => clamp(w - d, 260, 700))} />}
        {codeMode && (
          <aside className="right" style={{ width: right, display: !page && showAssistant ? "flex" : "none" }}>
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

      {notice && (
        <div className="toast" role="status" key={notice}>
          {notice}
        </div>
      )}

      {mode === "forge" && (
        <footer>
          <span>{git?.is_repo ? git.changes.length === 0 ? "Everything is in a saved version" : `${git.changes.length} file${git.changes.length === 1 ? "" : "s"} changed since your last saved version` : (workspace?.root ?? "No project folder open")}</span>
          <span className="actions">
            {!page && (
              <>
                <button aria-pressed={showTerminal} onClick={() => setShowTerminal((v) => !v)} title="Show or hide the window for typing commands (Ctrl+`)">
                  Terminal
                </button>
                <button aria-pressed={showAssistant} onClick={() => setShowAssistant((v) => !v)} title="Show or hide the AI you can ask about your files (Ctrl+Shift+A)">
                  Assistant
                </button>
              </>
            )}
            {themeButton}
            {stopButton("Stop everything")}
          </span>
        </footer>
      )}
      <Dialog />
    </div>
    </>
  );
}
