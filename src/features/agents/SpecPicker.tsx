import type { ReactNode } from "react";
import More from "../../components/More";
import type { AgentSpec } from "../../ipc";
import { PRESETS } from "../../lib/agents";

/** Which AI program to run. `children` are extra settings shown with the rarely needed ones. */
export default function SpecPicker({ spec, onChange, children }: { spec: AgentSpec; onChange: (spec: AgentSpec) => void; children?: ReactNode }) {
  const preset = PRESETS.find((p) => p.spec.prompt_flag === spec.prompt_flag && p.spec.command === spec.command);
  const own = spec.prompt_flag === null;
  return (
    <>
      <label>
        <span>AI program</span>
        <select value={preset?.label ?? "Another program"} onChange={(e) => onChange(PRESETS.find((p) => p.label === e.target.value)!.spec)}>
          {PRESETS.map((p) => (
            <option key={p.label}>{p.label}</option>
          ))}
        </select>
      </label>
      {own && (
        <label>
          <span>Command that starts it</span>
          <input value={spec.command} onChange={(e) => onChange({ ...spec, command: e.target.value })} />
        </label>
      )}
      <More label="More options">
        <div className="field-stack">
          {children}
          {own ? (
            <label>
              <span>Words it shows when it is ready</span>
              <input value={spec.ready_text} placeholder="Optional" onChange={(e) => onChange({ ...spec, ready_text: e.target.value })} />
            </label>
          ) : (
            <label>
              <span>Command that starts it</span>
              <input value={spec.command} onChange={(e) => onChange({ ...spec, command: e.target.value })} />
            </label>
          )}
        </div>
      </More>
    </>
  );
}
