import { useMemo } from "react";
import HowTo from "../../components/HowTo";
import { devopsApi } from "../../ipc/devops";
import { TASK_STATES } from "../../lib/names";
import { goTo } from "../../nav";
import PageBar from "../journey/PageBar";
import { usePoll } from "./hooks";
import { ago, heatmap, localDay, plainSubject } from "./lib";

const num = (n: number) => n.toLocaleString();
const ORDER = ["todo", "doing", "verifying", "review", "done"];
const nice = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

function Stat({ value, label, note }: { value: string; label: string; note?: string }) {
  return (
    <section className="panel stat">
      <span className="score-m">{value}</span>
      <span>
        {label}
        {note && <small className="quiet">{note}</small>}
      </span>
    </section>
  );
}

export default function Dashboard({ workspaceId }: { workspaceId: string }) {
  const { data: d, reload } = usePoll(() => devopsApi.dashboard(workspaceId), null);
  const today = localDay(new Date());
  const map = useMemo(() => (d ? heatmap(d.git.days, today) : null), [d, today]);

  const bar = (
    <PageBar title="Progress" note={d ? undefined : "Counting…"}>
      <button onClick={() => void reload()}>Refresh</button>
      <HowTo id="dashboard" what="How your project is going, counted from what really happened." steps={["Save versions, finish tasks and run checks. The numbers here follow.", "Press Refresh to count again."]} />
    </PageBar>
  );
  if (!d || !map) return bar;

  const g = d.git;
  const m = d.models;
  const tasks = [...d.tasks].sort((a, b) => ORDER.indexOf(a.name) - ORDER.indexOf(b.name));
  const total = tasks.reduce((n, t) => n + t.count, 0);
  const done = tasks.find((t) => t.name === "done")?.count ?? 0;
  const cols = `repeat(${map.weeks.length}, 12px)`;

  return (
    <>
      {bar}
      <div className="stats">
        <Stat value={num(g.total_commits)} label="versions saved" note={g.last_commit ? `Last one ${ago(g.last_commit.at * 1000)}` : undefined} />
        <Stat value={num(g.current_streak)} label={g.current_streak === 1 ? "day in a row" : "days in a row"} note="with a saved version" />
        <Stat value={total ? `${done}/${total}` : "0"} label="tasks done" />
        <Stat value={d.tests.runs ? `${Math.round((d.tests.pass_rate ?? 0) * 100)}%` : "0"} label={d.tests.runs ? "of checks passed" : "checks run"} note={d.tests.runs ? `${num(d.tests.runs)} run so far` : undefined} />
      </div>
      <section className="panel">
        <h2>Days you saved your work</h2>
        {g.total_commits === 0 ? (
          <div className="blank">
            <p>No saved versions yet</p>
            <button className="primary" onClick={() => goTo("git")}>
              Save the first version
            </button>
          </div>
        ) : (
          <>
            <div className="heat" role="img" aria-label={`Calendar of the last year: ${g.commits_last_year} saved versions`}>
              <div className="heat-months" style={{ gridTemplateColumns: cols }}>
                {map.months.map((mo) => (
                  <span key={mo.col} style={{ gridColumn: mo.col + 1 }}>
                    {mo.label}
                  </span>
                ))}
              </div>
              <div className="heat-grid" style={{ gridTemplateColumns: cols }}>
                {map.weeks.map((week, w) =>
                  week.map((cell, r) =>
                    cell ? <span key={`${w}-${r}`} className={`l${cell.level}`} style={{ gridColumn: w + 1, gridRow: r + 1 }} title={`${nice(cell.day)}: ${cell.count === 0 ? "nothing saved" : `${cell.count} saved version${cell.count === 1 ? "" : "s"}`}`} /> : null,
                  ),
                )}
              </div>
            </div>
            {g.last_commit && <p className="hint">Last saved: {plainSubject(g.last_commit.subject)}</p>}
          </>
        )}
      </section>
      <div className="pair">
        <section className="panel">
          <h2>Tasks</h2>
          {total === 0 ? (
            <p className="hint">
              No tasks yet.{" "}
              <button className="link" onClick={() => goTo("board")}>
                Add one
              </button>
            </p>
          ) : (
            <div className="bars wide-bars">
              {tasks.map((t) => (
                <span key={t.name}>
                  {TASK_STATES[t.name] ?? t.name}
                  <i style={{ ["--v" as string]: t.count / total }} />
                  <span>{t.count}</span>
                </span>
              ))}
            </div>
          )}
        </section>
        <section className="panel">
          <h2>AI</h2>
          {m.calls === 0 && d.agent_total === 0 ? (
            <p className="hint">The AI has not been used yet.</p>
          ) : (
            <ul className="rows">
              <li>
                <span>Requests sent</span>
                <span>{num(m.calls)}</span>
              </li>
              {m.errors > 0 && (
                <li>
                  <span>Did not work</span>
                  <span>{num(m.errors)}</span>
                </li>
              )}
              {m.cost_estimate !== null && (
                <li>
                  <span>Cost so far (estimate)</span>
                  <span>{m.cost_estimate > 0 && m.cost_estimate < 0.01 ? "under $0.01" : `$${m.cost_estimate.toFixed(2)}`}</span>
                </li>
              )}
              {d.agent_total > 0 && (
                <li>
                  <span>Things your helpers did</span>
                  <span>{num(d.agent_total)}</span>
                </li>
              )}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
