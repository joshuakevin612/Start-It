import { useState, type FormEvent } from "react";
import { api, type AgentSpec, type Bay } from "../../ipc";
import { PRESETS } from "../../lib/agents";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import { useStore } from "../../store";
import { TerminalView } from "../Terminals";
import SpecPicker from "./SpecPicker";

const ROLE = { solo: "single helper", lead: "Lead", maker: "Maker", critic: "Critic" } as const;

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
    if (bay.exit_code === null && (await ask(`Close "${bay.name}"? The helper stops right away, and anything it was in the middle of is not finished.`, { confirmLabel: "Close this Bay" })) === null) return;
    await run(() => api.ptyClose(bay.id));
  }

  return (
    <div className="bays">
      <div className="bay-controls">
        <HowTo
          id="agents-bays"
          what={
            <>
              A <Term k="bay">Bay</Term> is a window where one AI helper (an <Term k="agent">agent</Term> such as Claude Code) works on your project. You can open
              several at once. A <Term k="squad">Squad</Term> opens a whole team for one goal.
            </>
          }
          steps={[
            "Pick the AI helper you use. It must already be installed on this computer; if its window says the program was not found, install it first.",
            "Click “Open a Bay”. You can type a first instruction, or leave it empty and talk to the helper inside its window.",
            "If a Bay asks you to sign in or to trust the folder, click inside it and answer yourself. StartIt never types that for you.",
            "To get a whole team working on one goal, write the goal in the second row and click “Start the Squad”.",
          ]}
        />
        <form className="agent-form" onSubmit={openBay}>
          <SpecPicker spec={spec} onChange={setSpec} />
          <label>
            Name for this Bay (optional)
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="wide">
            First instruction (optional)
            <input value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </label>
          <button className="primary" disabled={busy || !spec.command.trim()}>
            Open a Bay
          </button>
        </form>
        <div className="agent-form">
          <label className="wide">
            Goal for the team: one Lead (plans), {makers} Maker{makers > 1 ? "s" : ""} (build) and a Critic (checks), all using the AI helper chosen above
            <input value={goal} onChange={(e) => setGoal(e.target.value)} />
          </label>
          <label>
            Number of Makers
            <input type="number" min={1} max={4} value={makers} onChange={(e) => setMakers(Number(e.target.value) || 1)} />
          </label>
          <button className="primary" disabled={busy || !goal.trim() || !spec.command.trim()} onClick={startSquad}>
            Start the Squad
          </button>
        </div>
      </div>
      {bays.length === 0 && <p className="hint pad">No Bay is open yet. Choose an AI helper above and click “Open a Bay”.</p>}
      <div className="bay-grid" hidden={bays.length === 0}>
        {bays.map((bay) => (
          <section key={bay.id} className="bay">
            <header>
              <strong>{bay.name}</strong>
              <span className={bay.exit_code === null ? "ok" : "hint"} title={bay.command}>
                {ROLE[bay.role]} · {bay.exit_code !== null ? "finished" : bay.waiting_prompt ? "starting up" : "working"}
              </span>
              <button title="Close this Bay and stop the helper" aria-label={`Close ${bay.name}`} onClick={() => void close(bay)}>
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
