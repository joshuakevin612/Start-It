import { useCodeMode } from "../nav";
import { useCallback, useEffect, useState } from "react";
import ErrorLine from "../components/ErrorLine";
import HowTo from "../components/HowTo";
import Term from "../components/Term";
import { api, type ModelCall, type ProviderView } from "../ipc";
import { goTo } from "../nav";
import { useStore } from "../store";

export default function Settings() {
  const code = useCodeMode();
  const { fail } = useStore();
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [calls, setCalls] = useState<ModelCall[]>([]);
  const [tray, setTray] = useState(true);

  const load = useCallback(() => {
    api.providers().then(setProviders, fail);
    api.modelCalls().then(setCalls, fail);
    api.closeToTray().then(setTray, fail);
  }, [fail]);
  useEffect(load, [load]);

  return (
    <div className="page">
      <h2>Settings</h2>
      <HowTo
        id="settings"
        what="Options for how StartIt runs, and a list of the recent requests StartIt sent to AI companies."
        steps={[
          "Decide whether StartIt should keep running when you close its window (the first option).",
          "To add or change an AI key, click “Open the Keys page”.",
          "Look at “Recent AI requests” if you want to see what was asked, how long it took and what it cost.",
        ]}
      />
      <h2>Coding tools</h2>
      <label className="switch-line">
        <input type="checkbox" role="switch" className="switch" checked={code.on} onChange={(e) => code.set(e.target.checked)} />
        <span className="switch-text">Developer mode</span>
        <span className="switch-state">{code.on ? "On" : "Off"}</span>
      </label>
      <p className="hint">Turn this on only if you build software yourself. It adds a Code area with a file editor, a terminal and AI coding helpers.</p>
      <h2>Background running</h2>
      <label className="check">
        <input
          type="checkbox"
          checked={tray}
          onChange={(e) => {
            const on = e.target.checked;
            api.setCloseToTray(on).then(() => setTray(on), fail);
          }}
        />
        Keep StartIt running in the background when I close the window
      </label>
      <p className="hint">
        On: closing the window hides StartIt in the <Term k="tray">tray</Term> (near the clock), so schedules, scheduled posts and automatic
        test runs keep going. Click the tray icon to open it again or to quit. Off: closing the window quits StartIt.
      </p>

      <h2>AI keys and accounts</h2>
      <p className="hint">
        {providers.length === 0
          ? "No AI key is added yet."
          : `${providers.filter((p) => p.enabled && (p.has_key || p.kind === "openai_compatible")).length} AI account(s) ready to use.`}{" "}
        Every key (AI, Vercel, LinkedIn) is added in one place.
      </p>
      <button className="primary" onClick={() => goTo("keys")}>
        Open the Keys page
      </button>

      {code.on && (
      <>
      <h2>Recent AI requests</h2>
      {calls.length === 0 ? (
        <p className="hint">Nothing has been sent to an AI yet. Requests appear here after you use any of the AI buttons.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>AI model</th>
              <th><Term k="latency">Time to answer</Term></th>
              <th><Term k="tokens">Text in / out</Term></th>
              <th>Cost (estimate only)</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {calls.map((c, i) => (
              <tr key={i}>
                <td>{new Date(c.at).toLocaleString()}</td>
                <td>
                  <code>{c.model}</code>
                </td>
                <td>{(c.latency_ms / 1000).toFixed(1)} s</td>
                <td>
                  {c.input_tokens ?? "–"} / {c.output_tokens ?? "–"}
                </td>
                <td>{c.cost_estimate == null ? "–" : `$${c.cost_estimate.toFixed(4)}`}</td>
                <td className={c.error ? "warn" : ""}>{c.error ? <ErrorLine error={c.error} /> : "Worked"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      </>
      )}
    </div>
  );
}
