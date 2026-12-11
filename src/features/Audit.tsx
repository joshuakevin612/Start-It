import { plainAction, plainActor, plainTarget } from "../lib/readable";
import { useCallback, useEffect, useState } from "react";
import HowTo from "../components/HowTo";
import Term from "../components/Term";
import { api, type AuditEvent } from "../ipc";
import { useStore } from "../store";

export default function Audit() {
  const fail = useStore((s) => s.fail);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [intact, setIntact] = useState<boolean | null>(null);

  const load = useCallback(() => {
    api.audit().then(setEvents, fail);
    api.auditVerify().then(setIntact, fail);
  }, [fail]);
  useEffect(load, [load]);

  return (
    <div className="page">
      <h2>Audit log</h2>
      <HowTo
        id="audit"
        what={<>A permanent record of everything StartIt and your AI helpers did: files changed, commands run, things published. It is there so you can always check what happened.</>}
        steps={[
          "Read down the list: the newest action is first.",
          "“Who” is you or an AI helper. “Result” says whether it worked.",
          <>Look at the line below the title: it checks the record has not been tampered with (a <Term k="hashchain">chain check</Term>).</>,
        ]}
      />
      <p className={intact === false ? "warn" : "hint"}>
        {intact === null ? "Checking…" : intact ? "Record check passed: no entry has been changed or removed." : "Record check FAILED: the log was altered after it was written."}{" "}
        Showing the latest {events.length} actions. <button onClick={load}>Check again</button>
      </p>
      {events.length === 0 && <p className="hint">Nothing has been recorded yet. Actions appear here as soon as you or an agent does something.</p>}
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Who</th>
            <th>What</th>
            <th>On what</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          {events.map((e) => (
            <tr key={e.id}>
              <td>{new Date(e.at).toLocaleString()}</td>
              <td>{plainActor(e.actor)}</td>
              <td>{plainAction(e.action)}</td>
              <td>{plainTarget(e.target)}</td>
              <td className={e.outcome === "ok" ? "" : "warn"}>{e.outcome}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
