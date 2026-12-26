import { useState, type FormEvent } from "react";
import { api, type AgentSpec, type AgentsState } from "../../ipc";
import { PRESETS } from "../../lib/agents";
import { Segments } from "../../components/Tabs";
import { useStore } from "../../store";
import { toLocalInput } from "../devops/lib";
import SpecPicker from "./SpecPicker";

type Props = { workspaceId: string; state: AgentsState; act: (action: () => Promise<unknown>) => Promise<boolean> };

const when = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const REPEATS: [string, string][] = [
  ["", "Only once"],
  ["60", "Every hour"],
  ["1440", "Every day"],
  ["10080", "Every week"],
];
const every = (minutes: number) => REPEATS.find(([m]) => Number(m) === minutes)?.[1] ?? (minutes % 60 === 0 ? `Every ${minutes / 60} hours` : `Every ${minutes} minutes`);

export default function Schedules({ workspaceId, state, act }: Props) {
  const { ask, fail } = useStore();
  const [spec, setSpec] = useState<AgentSpec>(PRESETS[0].spec);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [at, setAt] = useState(() => toLocalInput(Date.now() + 3_600_000));
  const [repeat, setRepeat] = useState("");
  const [kind, setKind] = useState<"one" | "team">("one");

  const add = (e: FormEvent) => {
    e.preventDefault();
    const nextRun = new Date(at).getTime();
    if (!(nextRun > Date.now())) return fail("Pick a time in the future.");
    void act(() =>
      api.scheduleAdd(workspaceId, { title, prompt, spec, squad: kind === "team", next_run: nextRun, every_minutes: repeat ? Number(repeat) : null, enabled: true }),
    ).then((ok) => ok && (setTitle(""), setPrompt("")));
  };

  async function remove(id: number, name: string) {
    if ((await ask(`Delete “${name}”? It will not run again.`, { confirmLabel: "Delete" })) === null) return;
    await act(() => api.scheduleDelete(id));
  }

  return (
    <div className="split">
      <form className="panel field-stack" onSubmit={add}>
        <label>
          <span>What should it do?</span>
          <textarea rows={4} value={prompt} placeholder="Check the project and list what is broken" onChange={(e) => setPrompt(e.target.value)} />
        </label>
        <label>
          <span>Short name</span>
          <input value={title} placeholder="Morning check" onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          <span>First time</span>
          <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
        </label>
        <label>
          <span>Repeat</span>
          <select value={repeat} onChange={(e) => setRepeat(e.target.value)}>
            {REPEATS.map(([m, label]) => (
              <option key={m} value={m}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Segments role="radio" label="One helper or a team" value={kind} onPick={setKind} items={[{ id: "one", label: "One helper" }, { id: "team", label: "A team" }]} />
        <SpecPicker spec={spec} onChange={setSpec} />
        <button className="primary" disabled={!title.trim() || !prompt.trim() || !at || !spec.command.trim()}>
          Add to schedule
        </button>
      </form>
      <section className="panel">
        {state.schedules.length === 0 ? (
          <div className="blank">
            <p>Nothing scheduled</p>
          </div>
        ) : (
          state.schedules.map((s) => (
            <article key={s.id} className="scheduled">
              <header>
                <h2>{s.title}</h2>
                <span className="quiet">{s.enabled ? `Next: ${when(s.next_run)}` : s.every_minutes || !s.last_run ? "Paused" : "Done"}</span>
              </header>
              <p>{s.prompt}</p>
              <p className="hint">
                {s.squad ? "A team" : "One helper"} · {s.every_minutes ? every(s.every_minutes) : "Only once"}
                {s.last_run ? ` · Last time, ${when(s.last_run)}: ${s.last_result}` : ""}
              </p>
              <div className="actions">
                {(s.enabled || s.every_minutes || !s.last_run) && <button onClick={() => void act(() => api.scheduleEnable(s.id, !s.enabled))}>{s.enabled ? "Pause" : "Resume"}</button>}
                <button className="plain danger" onClick={() => void remove(s.id, s.title)}>
                  Delete
                </button>
              </div>
            </article>
          ))
        )}
      </section>
    </div>
  );
}
