import { useCallback, useEffect, useState } from "react";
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
      <p className={intact === false ? "warn" : "hint"}>
        {intact === null ? "Checking…" : intact ? "Hash chain is intact." : "Hash chain is broken: the log was altered."}{" "}
        Showing the latest {events.length} actions. <button onClick={load}>Refresh</button>
      </p>
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Actor</th>
            <th>Action</th>
            <th>Target</th>
            <th>Outcome</th>
          </tr>
        </thead>
        <tbody>
          {events.map((e) => (
            <tr key={e.id}>
              <td>{new Date(e.at).toLocaleString()}</td>
              <td>{e.actor}</td>
              <td>{e.action}</td>
              <td>{e.target}</td>
              <td className={e.outcome === "ok" ? "" : "warn"}>{e.outcome}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
