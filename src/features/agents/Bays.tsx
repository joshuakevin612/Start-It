import { useState, type FormEvent } from "react";
import { api, type AgentSpec, type Bay } from "../../ipc";
import { PRESETS } from "../../lib/agents";
import { useStore } from "../../store";
import { TerminalView } from "../Terminals";
import SpecPicker from "./SpecPicker";

type Props = { workspaceId: string; bays: Bay[]; theme: "dark" | "light"; visible: boolean; reload: () => void };

export default function Bays({ workspaceId, bays, theme, visible, reload }: Props) {
  const { fail, ask } = useStore();
  const [spec, setSpec] = useState<AgentSpec>(PRESETS[0].spec);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [goal, setGoal] = useState("");
  const [makers, setMakers] = useState(2);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
    } catch (e) {
      fail(e);
    }
    setBusy(false);
    reload();
  }

  const openBay = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.bayOpen(workspaceId, name, spec, prompt.trim() || null));
  };
  const startSquad = () =>
    void run(async () => {
      await api.squadStart(workspaceId, spec, makers, goal);
      setGoal("");
    });

  async function close(bay: Bay) {
    if (bay.exit_code === null && (await ask(`Kill ${bay.name}?`, { confirmLabel: "Kill" })) === null) return;
    await run(() => api.ptyClose(bay.id));
  }

  return (
    <div className="bays">
      <div className="bay-controls">
        <form className="agent-form" onSubmit={openBay}>
          <SpecPicker spec={spec} onChange={setSpec} />
          <label>
            Bay name (optional)
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="wide">
            First prompt (optional)
            <input value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </label>
          <button className="primary" disabled={busy || !spec.command.trim()}>
            Open Bay
          </button>
        </form>
        <div className="agent-form">
          <label className="wide">
            Squad goal — a Lead, {makers} Maker{makers > 1 ? "s" : ""} and a Critic, using the CLI above
            <input value={goal} onChange={(e) => setGoal(e.target.value)} />
          </label>
          <label>
            Makers
            <input type="number" min={1} max={4} value={makers} onChange={(e) => setMakers(Number(e.target.value) || 1)} />
          </label>
          <button className="primary" disabled={busy || !goal.trim() || !spec.command.trim()} onClick={startSquad}>
            Start Squad
          </button>
        </div>
      </div>
      {bays.length === 0 && <p className="hint pad">No Bays running.</p>}
      <div className="bay-grid" hidden={bays.length === 0}>
        {bays.map((bay) => (
          <section key={bay.id} className="bay">
            <header>
              <strong>{bay.name}</strong>
              <span className={bay.exit_code === null ? "ok" : "hint"} title={bay.command}>
                {bay.role} · {bay.exit_code !== null ? `exited ${bay.exit_code}` : bay.waiting_prompt ? "waiting to be ready" : "running"}
              </span>
              <button aria-label={`Close ${bay.name}`} onClick={() => void close(bay)}>
                ×
              </button>
            </header>
            <div className="terminal-area">
              <TerminalView id={bay.id} theme={theme} visible={visible} focus={false} />
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
