import { useState, type FormEvent } from "react";
import { api, type AgentSpec, type AgentsState } from "../../ipc";
import { PRESETS } from "../../lib/agents";
import HowTo from "../../components/HowTo";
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
    if ((await ask(`Delete the schedule "${name}"? It will not run again.`, { confirmLabel: "Delete schedule" })) === null) return;
    await act(() => api.scheduleDelete(id));
  }

  return (
    <div className="page">
      <HowTo
        id="agents-schedules"
        what="Tell an AI helper to do something later, or on repeat, without you being there. For example: every morning, check the project and list what is broken."
        steps={[
          "Give it a short title so you can recognise it.",
          "Write the instruction in plain words, as if you were asking a colleague.",
          "Pick the day and time of the first run. Optionally fill “Repeat every” to run it again and again.",
          "Click “Add this schedule”. You can pause or delete it from the list at any time.",
        ]}
      />
      <h2>Scheduled instructions</h2>
      <p className="hint">
        They run while StartIt is running, including when it is minimised to the tray. One that was missed while StartIt was closed runs once when it starts again.
        A scheduled helper works without you watching, so keep the instruction specific.
      </p>
      {state.schedules.length === 0 ? (
        <p className="hint">Nothing is scheduled yet. Fill in the form below to add the first one.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Schedule</th>
              <th>Runs next</th>
              <th>Last time</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {state.schedules.map((s) => (
              <tr key={s.id}>
                <td>
                  {s.title}
                  <div className="hint">
                    {s.squad ? "Whole team" : "One helper"} · {s.spec.command}
                    {s.every_minutes ? ` · repeats every ${s.every_minutes} minutes` : ""}
                  </div>
                </td>
                <td>{s.enabled ? when(s.next_run) : "paused"}</td>
                <td>
                  {s.last_run ? `${when(s.last_run)}: ` : ""}
                  {s.last_result || "has not run yet"}
                </td>
                <td className="actions">
                  <button onClick={() => void act(() => api.scheduleEnable(s.id, !s.enabled))}>
                    {s.enabled ? "Pause" : "Resume"}
                  </button>
                  <button onClick={() => void remove(s.id, s.title)}>Delete schedule</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form className="agent-form" onSubmit={add}>
        <label>
          Short title
          <input value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <SpecPicker spec={spec} onChange={setSpec} />
        <label className="wide">
          What it should do (the instruction)
          <input value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        </label>
        <label>
          Day and time of the first run
          <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
        </label>
        <label>
          Repeat every this many minutes (optional)
          <input type="number" min={5} value={every} onChange={(e) => setEvery(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={squad} onChange={(e) => setSquad(e.target.checked)} />
          Use a whole Squad team instead of one helper
        </label>
        <button disabled={!title.trim() || !prompt.trim() || !at || !spec.command.trim()}>Add this schedule</button>
      </form>
    </div>
  );
}
