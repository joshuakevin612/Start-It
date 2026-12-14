import More from "../../components/More";
import type { AgentSpec } from "../../ipc";
import { PRESETS } from "../../lib/agents";

export default function SpecPicker({ spec, onChange }: { spec: AgentSpec; onChange: (spec: AgentSpec) => void }) {
  const preset = PRESETS.find((p) => p.spec.prompt_flag === spec.prompt_flag && p.spec.command === spec.command);
  return (
    <>
      <label>
        AI helper
        <select
          value={preset?.label ?? "Custom"}
          onChange={(e) => onChange(PRESETS.find((p) => p.label === e.target.value)!.spec)}
        >
          {PRESETS.map((p) => (
            <option key={p.label}>{p.label}</option>
          ))}
        </select>
      </label>
      <More label="Program settings">
      <label>
        Program to start (its command)
        <input value={spec.command} onChange={(e) => onChange({ ...spec, command: e.target.value })} />
      </label>
      {spec.prompt_flag === null && (
        <label>
          Words that show it is ready (optional)
          <input value={spec.ready_text} onChange={(e) => onChange({ ...spec, ready_text: e.target.value })} />
        </label>
      )}
      </More>
    </>
  );
}
