import { useCallback, useEffect, useState } from "react";
import { Check, TriangleAlert } from "lucide-react";
import HowTo from "../components/HowTo";
import SearchList from "../components/SearchList";
import { api, type AuditEvent } from "../ipc";
import { plainAbout, plainAction, plainActor, plainOutcome } from "../lib/readable";
import { useStore } from "../store";
import PageBar from "./journey/PageBar";

export default function Audit() {
  const fail = useStore((s) => s.fail);
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [intact, setIntact] = useState<boolean | null>(null);

  const load = useCallback(() => {
    api.audit().then(setEvents, fail);
    api.auditVerify().then(setIntact, fail);
  }, [fail]);
  useEffect(load, [load]);

  return (
    <div className="page">
      <PageBar title="Activity">
        <button onClick={load}>Refresh</button>
        <HowTo
          id="audit"
          what="Everything StartIt and your AI helpers did, newest first. Nothing here can be edited or removed."
          steps={["Search for a word, such as “published” or a file name.", "Click a line to see who did it and whether it worked."]}
        />
      </PageBar>
      <div className="panel narrow">
        {intact !== null && (
          <p className={`record-check ${intact ? "ok" : "warn"}`}>
            {intact ? <Check size={16} strokeWidth={1.8} aria-hidden="true" /> : <TriangleAlert size={16} strokeWidth={1.8} aria-hidden="true" />}
            {intact ? "This record is complete. Nothing was changed or removed." : "Someone or something changed this record after it was written."}
          </p>
        )}
        {events && (
          <SearchList
            label="Search activity"
            empty="Nothing yet. What you and your helpers do shows up here."
            failedLabel="Did not work"
            // Adding a task writes two records, one with the title and one with its number. Showing both reads as two tasks.
            items={events.filter((e) => e.action !== "kanban.created").map((e) => {
              const target = plainAbout(e.action, e.target);
              const failed = e.outcome.startsWith("failed") || e.outcome.startsWith("error") || e.outcome.startsWith("could not");
              const result = plainOutcome(e.outcome);
              return {
                id: e.id,
                at: e.at,
                title: plainAction(e.action),
                failed,
                about: target,
                tag: failed ? "Did not work" : plainActor(e.actor),
                words: `${plainActor(e.actor)} ${target} ${result}`,
                body: (
                  <dl className="facts">
                    <div><dt>Who</dt><dd>{plainActor(e.actor)}</dd></div>
                    {target && <div><dt>What</dt><dd>{target}</dd></div>}
                    <div><dt>Result</dt><dd className={failed ? "warn" : ""}>{result || "Worked"}</dd></div>
                    <div><dt>When</dt><dd>{new Date(e.at).toLocaleString()}</dd></div>
                  </dl>
                ),
              };
            })}
          />
        )}
      </div>
    </div>
  );
}
