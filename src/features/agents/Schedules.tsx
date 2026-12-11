import { useState, type FormEvent } from "react";
import { api, type AgentSpec, type AgentsState } from "../../ipc";
import { PRESETS } from "../../lib/agents";
import { useStore } from "../../store";
import SpecPicker from "./SpecPicker";

type Props = { workspaceId: string; state: AgentsState; act: (action: () => Promise<unknown>) => Promise<boolean> };

const when = (ms: number) => new Date(ms).toLocaleString();

export default function Schedules({ workspaceId, state, act }: Props) {
  const { ask, fail } = useStore();
  const [spec, setSpec] = useState<AgentSpec>(PRESETS[0].spec);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [at, setAt] = useState("");
  const [every, setEvery] = useState("");
  const [squad, setSquad] = useState(false);

  const add = (e: FormEvent) => {
    e.preventDefault();
    const nextRun = new Date(at).getTime();
    if (!(nextRun > Date.now())) return fail("Pick a time in the future.");
    void act(() =>
      api.scheduleAdd(workspaceId, {
        title,
        prompt,
        spec,
        squad,
        next_run: nextRun,
        every_minutes: every ? Number(every) : null,
        enabled: true,
      }),
    ).then((ok) => ok && (setTitle(""), setPrompt("")));
  };

  async function remove(id: number, name: string) {
    if ((await ask(`Delete the schedule "${name}"?`, { confirmLabel: "Delete" })) === null) return;
    await act(() => api.scheduleDelete(id));
  }

  return (
    <div className="page">
      <h2>Scheduled prompts</h2>
      <p className="hint">
        They run while StartIt is open. One that was missed while it was closed runs once when it opens. A scheduled agent
        acts without you watching, within its own permission settings.
      </p>
      {state.schedules.length === 0 ? (
        <p className="hint">Nothing is scheduled.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Title</th>
              <th>Next run</th>
              <th>Last result</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {state.schedules.map((s) => (
              <tr key={s.id}>
                <td>
                  {s.title}
                  <div className="hint">
                    {s.squad ? "Squad" : "One agent"} · {s.spec.command}
                    {s.every_minutes ? ` · every ${s.every_minutes} min` : ""}
                  </div>
                </td>
                <td>{s.enabled ? when(s.next_run) : "paused"}</td>
                <td>
                  {s.last_run ? `${when(s.last_run)}: ` : ""}
                  {s.last_result || "not run yet"}
                </td>
                <td className="actions">
                  <button onClick={() => void act(() => api.scheduleEnable(s.id, !s.enabled))}>
                    {s.enabled ? "Pause" : "Resume"}
                  </button>
                  <button onClick={() => void remove(s.id, s.title)}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form className="agent-form" onSubmit={add}>
        <label>
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <SpecPicker spec={spec} onChange={setSpec} />
        <label className="wide">
          Prompt
          <input value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        </label>
        <label>
          First run
          <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
        </label>
        <label>
          Repeat (minutes, optional)
          <input type="number" min={5} value={every} onChange={(e) => setEvery(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={squad} onChange={(e) => setSquad(e.target.checked)} />
          Run as a Squad
        </label>
        <button disabled={!title.trim() || !prompt.trim() || !at || !spec.command.trim()}>Schedule</button>
      </form>
    </div>
  );
}
