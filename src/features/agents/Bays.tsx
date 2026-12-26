import { X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { api, type AgentSpec, type Bay } from "../../ipc";
import { PRESETS } from "../../lib/agents";
import { HELPER_ROLES, helperName } from "../../lib/names";
import { Segments } from "../../components/Tabs";
import { useStore } from "../../store";
import { TerminalView } from "../Terminals";
import SpecPicker from "./SpecPicker";

const TEAM = ["lead", "maker", "critic"] as const;

type Props = { workspaceId: string; bays: Bay[]; theme: "dark" | "light"; visible: boolean; reload: () => void };

/** Start one helper or a team, and watch each one in its own window. */
export default function Bays({ workspaceId, bays, theme, visible, reload }: Props) {
  const { fail, ask } = useStore();
  const [kind, setKind] = useState<"one" | "team">("one");
  const [spec, setSpec] = useState<AgentSpec>(PRESETS[0].spec);
  const [name, setName] = useState("");
  const [text, setText] = useState("");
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

  const start = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (kind === "team") await api.squadStart(workspaceId, spec, makers, text);
      else await api.bayOpen(workspaceId, name, spec, text.trim() || null);
      setText("");
      setName("");
    });
  };

  async function close(bay: Bay) {
    if (bay.exit_code === null && (await ask(`Stop ${helperName(bay.name)}? Anything it is in the middle of stays unfinished.`, { confirmLabel: "Stop this helper" })) === null) return;
    await run(() => api.ptyClose(bay.id));
  }

  return (
    <>
      <form className="panel start-helper" onSubmit={start}>
        <Segments
          role="radio"
          label="One helper or a team"
          value={kind}
          onPick={setKind}
          items={[
            { id: "one", label: "One helper" },
            { id: "team", label: "A team" },
          ]}
        />
        <label>
          <span>{kind === "team" ? "What should the team achieve?" : "What should it do?"}</span>
          <textarea rows={4} value={text} placeholder={kind === "team" ? "Add a contact page and test it" : "Optional. You can also type in its window"} onChange={(e) => setText(e.target.value)} />
        </label>
        {kind === "team" && (
          <>
            <ul className="team">
              {TEAM.map((r) => (
                <li key={r}>
                  <b>{r === "maker" ? `${makers} ${makers === 1 ? "Builder" : "Builders"}` : HELPER_ROLES[r].name}</b>
                  <span className="quiet">{r === "maker" && makers > 1 ? "Do the work" : HELPER_ROLES[r].does}</span>
                </li>
              ))}
            </ul>
            <label>
              <span>How many Builders</span>
              <input type="number" min={1} max={4} value={makers} onChange={(e) => setMakers(Math.min(4, Math.max(1, Number(e.target.value) || 1)))} />
            </label>
          </>
        )}
        <SpecPicker spec={spec} onChange={setSpec}>
          {kind === "one" && (
            <label>
              <span>Name for this helper</span>
              <input value={name} placeholder="Optional" onChange={(e) => setName(e.target.value)} />
            </label>
          )}
        </SpecPicker>
        <button className="primary" disabled={busy || !spec.command.trim() || (kind === "team" && !text.trim())}>
          {busy ? "Starting…" : kind === "team" ? "Start the team" : "Start helper"}
        </button>
      </form>
      {bays.length === 0 ? (
        <div className="panel blank">
          <p>Helpers you start work here</p>
        </div>
      ) : (
        <div className="bay-grid">
          {bays.map((bay) => {
            const state = bay.exit_code !== null ? "Finished" : bay.waiting_prompt ? "Starting" : "Working";
            return (
              <section key={bay.id} className="bay">
                <header>
                  <strong>{helperName(bay.name)}</strong>
                  <span className="quiet" title={HELPER_ROLES[bay.role].does}>{bay.role === "solo" ? "" : HELPER_ROLES[bay.role].does}</span>
                  <span className="bay-state" data-state={state}>{state}</span>
                  <button className="icon" title="Stop and close" aria-label={`Close ${helperName(bay.name)}`} onClick={() => void close(bay)}>
                    <X size={15} strokeWidth={1.6} />
                  </button>
                </header>
                <div className="terminal-area">
                  <TerminalView id={bay.id} theme={theme} visible={visible} focus={false} />
                </div>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}

