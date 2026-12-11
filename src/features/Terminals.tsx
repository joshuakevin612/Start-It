import { listen } from "@tauri-apps/api/event";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import HowTo from "../components/HowTo";
import { api, type Session } from "../ipc";
import { baseName } from "../lib/text";
import { useStore } from "../store";

const THEMES = {
  dark: { background: "#101010", foreground: "#f0efed", cursor: "#2cc6e0", selectionBackground: "#1c4a54" },
  light: { background: "#fbfcfb", foreground: "#101010", cursor: "#0b7285", selectionBackground: "#bde8f0" },
};

// The session lives in the backend; this view only renders it, so it can be re-attached any time.
export function TerminalView({ id, visible, theme, focus = true }: { id: string; visible: boolean; theme: "dark" | "light"; focus?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const fail = useStore((s) => s.fail);

  useEffect(() => {
    const t = new Terminal({
      fontFamily: "Cascadia Mono, Consolas, monospace",
      fontSize: 13,
      cursorBlink: true,
      windowsPty: { backend: "conpty" },
    });
    const f = new FitAddon();
    t.loadAddon(f);
    t.open(host.current!);
    term.current = t;
    fit.current = f;
    let alive = true;
    // Listen before attaching: ConPTY waits for the reply to its cursor query.
    t.onData((data) => void api.ptyWrite(id, data).catch(() => {}));
    t.onResize(({ cols, rows }) => void api.ptyResize(id, cols, rows).catch(() => {}));
    api.ptyAttach(id, (bytes) => alive && t.write(bytes)).catch(fail);
    const observer = new ResizeObserver(() => {
      if (host.current?.offsetParent) f.fit();
    });
    observer.observe(host.current!);
    return () => {
      alive = false;
      observer.disconnect();
      t.dispose();
    };
  }, [id, fail]);

  useEffect(() => {
    if (term.current) term.current.options.theme = THEMES[theme];
  }, [theme]);

  useEffect(() => {
    if (visible && host.current?.offsetParent) {
      fit.current?.fit();
      if (focus) term.current?.focus();
    }
  }, [visible, focus]);

  return <div className="terminal-host" ref={host} style={{ display: visible ? "block" : "none" }} />;
}

export default function Terminals({ theme, visible }: { theme: "dark" | "light"; visible: boolean }) {
  const { workspace, fail } = useStore();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    const load = () =>
      api.ptyList().then((all) => {
        const list = all.filter((s) => s.owner === "user");
        setSessions(list);
        setActive((a) => (list.some((s) => s.id === a) ? a : (list[0]?.id ?? null)));
      }, fail);
    void load();
    const exited = listen("pty://exited", () => void load());
    const onStop = () => void load();
    window.addEventListener("startit:stopped", onStop);
    return () => {
      window.removeEventListener("startit:stopped", onStop);
      void exited.then((off) => off());
    };
  }, [fail]);

  async function open() {
    if (!workspace) return;
    try {
      const session = await api.ptyOpen(workspace.id, 100, 24);
      setSessions((s) => [...s.filter((x) => x.id !== session.id), session]);
      setActive(session.id);
    } catch (e) {
      fail(e);
    }
  }

  async function close(id: string) {
    await api.ptyClose(id).catch(fail);
    const rest = sessions.filter((s) => s.id !== id);
    setSessions(rest);
    if (active === id) setActive(rest[rest.length - 1]?.id ?? null);
  }

  return (
    <>
      <div className="tabs">
        {sessions.map((s, i) => (
          <div key={s.id} className={`tab${s.id === active ? " active" : ""}`}>
            <button onClick={() => setActive(s.id)} title={s.cwd}>
              {i + 1}: {s.title} · {baseName(s.cwd)}
              {s.exit_code !== null ? " (finished)" : ""}
            </button>
            <button className="tab-close" title="Close this terminal and stop whatever is running in it" aria-label="Close this terminal" onClick={() => void close(s.id)}>
              ×
            </button>
          </div>
        ))}
        <button className="tab-add" disabled={!workspace} title={workspace ? "Open a new terminal in your project folder" : "Open a project folder first"} onClick={() => void open()}>
          New terminal
        </button>
      </div>
      <div className="terminal-area">
        {sessions.length === 0 && (
          <div className="pad">
            <HowTo
              id="terminal"
              what="A terminal is a text window where you type commands to the computer. You can build a whole project without ever using it, because the AI helpers on the Agents page get their own windows."
              steps={[
                workspace ? "Click “New terminal” above." : "Open a project folder first, using the Files button on the left.",
                "Type a command and press Enter. Tools like npm or git work here, in your project folder.",
                "Click the × on its tab to close it.",
              ]}
            />
            <p className="hint">No terminal is open. {workspace ? "Click “New terminal” above if you need one." : "Open a project folder to be able to start one."}</p>
          </div>
        )}
        {sessions.map((s) => (
          <TerminalView key={s.id} id={s.id} theme={theme} visible={visible && s.id === active} />
        ))}
      </div>
    </>
  );
}
