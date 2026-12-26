import { useState } from "react";
import { Check } from "lucide-react";
import { api, type AgentsState, type Finding } from "../../ipc";
import { helperName } from "../../lib/names";

type Props = { workspaceId: string; state: AgentsState; act: (action: () => Promise<unknown>) => Promise<boolean> };

export default function Safety({ workspaceId, state, act }: Props) {
  const [findings, setFindings] = useState<Finding[] | null>(null);
  const owners = [...new Set(state.claims.map((c) => c.owner))];

  return (
    <div className="panel narrow">
      <div className="set-row">
        <span>
          Safety checks for this project
          <small>Look for passwords in every version saved, also from a terminal, and ask you before a helper uploads your work.</small>
        </span>
        {state.hooks_installed ? (
          <span className="ok state-ok">
            <Check size={16} strokeWidth={1.8} aria-hidden="true" />
            On
          </span>
        ) : (
          <button className="primary" onClick={() => void act(() => api.installHooks(workspaceId))}>
            Turn on
          </button>
        )}
      </div>
      <div className="set-row">
        <span>
          Passwords in the files you are about to save
          <small>{findings === null ? "StartIt also checks this each time you save a version." : findings.length === 0 ? "None found." : `Found ${findings.length}. Take ${findings.length === 1 ? "it" : "them"} out before you save.`}</small>
        </span>
        <button onClick={() => void act(async () => setFindings(await api.scanStaged(workspaceId)))}>Look now</button>
      </div>
      {!!findings?.length && (
        <ul className="rows">
          {findings.map((f) => (
            <li key={`${f.path}:${f.line}:${f.rule}`}>
              <span className="warn">{f.rule}</span>
              <span className="quiet">
                {f.path}
                {f.line > 0 && `, line ${f.line}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      <h3>Files helpers are working on</h3>
      {owners.length === 0 ? (
        <p className="hint">None right now.</p>
      ) : (
        <ul className="rows">
          {owners.map((o) => (
            <li key={o}>
              <span>
                <b>{helperName(o)}</b>
                <br />
                <span className="quiet">{state.claims.filter((c) => c.owner === o).map((c) => c.path).join(", ")}</span>
              </span>
              <button title="Lets other helpers change these files" onClick={() => void act(() => api.releaseClaims(workspaceId, o))}>
                Free
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
