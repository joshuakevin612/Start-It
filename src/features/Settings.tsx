import { useCodeMode } from "../nav";
import { useCallback, useEffect, useState } from "react";
import AiRequests from "./AiRequests";
import PageBar from "./journey/PageBar";
import Term from "../components/Term";
import { api, type ProviderView } from "../ipc";
import { goTo } from "../nav";
import { useStore } from "../store";

export default function Settings() {
  const code = useCodeMode();
  const { fail } = useStore();
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [tray, setTray] = useState(true);

  const load = useCallback(() => {
    api.providers().then(setProviders, fail);
    api.closeToTray().then(setTray, fail);
  }, [fail]);
  useEffect(load, [load]);
  const ready = providers.filter((p) => p.enabled && (p.has_key || p.kind === "openai_compatible")).length;

  return (
    <div className="page">
      <PageBar title="Settings" />
      <div className="panel settings">
      <label className="set-row">
        <span>
          Keep running when I close the window
          <small>
            Reminders and schedules keep going. StartIt stays in the <Term k="tray">tray</Term>, near the clock.
          </small>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={tray}
          onChange={(e) => {
            const on = e.target.checked;
            api.setCloseToTray(on).then(() => setTray(on), fail);
          }}
        />
      </label>
      <div className="set-row">
        <span>
          Keys
          <small>{ready === 0 ? "No AI account yet" : ready === 1 ? "1 AI account ready" : `${ready} AI accounts ready`}</small>
        </span>
        <button onClick={() => goTo("keys")}>Open</button>
      </div>
      <label className="set-row">
        <span>
          Developer mode
          <small>For people who write code. Adds a file editor, a terminal and AI coding helpers.</small>
        </span>
        <input type="checkbox" role="switch" className="switch" checked={code.on} onChange={(e) => code.set(e.target.checked)} />
      </label>

      <AiRequests />
      </div>
    </div>
  );
}
