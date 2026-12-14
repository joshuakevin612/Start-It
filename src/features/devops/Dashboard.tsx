import { useMemo } from "react";
import Tabs from "../../components/Tabs";
import HowTo from "../../components/HowTo";
import { devopsApi, type Named } from "../../ipc/devops";
import { useStore } from "../../store";
import { usePoll } from "./hooks";
import { heatmap, localDay, percent } from "./lib";

const num = (n: number) => n.toLocaleString();

function Tile({ value, label, title }: { value: string; label: string; title?: string }) {
  return (
    <div className="dv-tile" title={title}>
      <b>{value}</b>
      <span>{label}</span>
    </div>
  );
}

/** Horizontal bars, widest = the largest value. */
function Bars({ rows, unit, empty }: { rows: { name: string; count: number }[]; unit?: string; empty: string }) {
  if (rows.length === 0) return empty ? <p className="hint">{empty}</p> : null;
  const max = Math.max(...rows.map((r) => r.count));
  return (
    <ul className="dv-bars">
      {rows.map((r) => (
        <li key={r.name} title={`${r.name}: ${num(r.count)}${unit ? ` ${unit}` : ""}`}>
          <span className="dv-bar-name">{r.name}</span>
          <span className="dv-bar-track" aria-hidden="true">
            <span className="dv-bar-fill" style={{ width: `${percent(r.count, max)}%` }} />
          </span>
          <span className="dv-bar-count">{num(r.count)}</span>
        </li>
      ))}
    </ul>
  );
}

const STATUS: Record<string, string> = { todo: "To do", doing: "Doing", verifying: "Tests running", review: "Waiting for review", done: "Done" };
const ORDER = ["todo", "doing", "verifying", "review", "done"];

export default function Dashboard({ workspaceId }: { workspaceId: string }) {
  const say = useStore((s) => s.say);
  const { data: d, reload } = usePoll(() => devopsApi.dashboard(workspaceId), null);
  const today = localDay(new Date());
  const map = useMemo(() => (d ? heatmap(d.git.days, today) : null), [d, today]);
  if (!d || !map) return <p className="hint">Counting your project's files and saved versions…</p>;

  const g = d.git;
  const tasks: Named[] = [...d.tasks].sort((a, b) => ORDER.indexOf(a.name) - ORDER.indexOf(b.name));
  const m = d.models;
  const cols = `repeat(${map.weeks.length}, 12px)`;

  return (
    <>
      <div className="dv-head">
        <h2>Dashboard</h2>
        <button onClick={() => void reload().then(() => say("Refreshed"))}>Refresh</button>
      </div>
      <HowTo
        id="dashboard"
        what="A set of numbers about your project: how often you saved versions, how much code there is, how tasks and tests are going, and what the AI cost. All of it is counted from real activity, never invented."
        steps={[
          "Read it from the top. A section that says “No … yet” just means nothing has happened there yet.",
          "Click Refresh to count again after you have done some work.",
          "To make numbers appear: save versions on the Git page, add tasks on the Board, run tests on the Tests page.",
        ]}
      />
      <Tabs
        label="Dashboard"
        tabs={[
          {
            id: "code",
            label: "Code",
            body: (
              <>
                {!g.is_repo || g.total_commits === 0 ? (
                  <p className="hint">No saved versions yet. Save one on the Git page.</p>
                ) : (
                  <>
                    <div className="dv-tiles">
                      <Tile value={num(g.total_commits)} label="versions saved" />
                      <Tile value={`${g.current_streak} day${g.current_streak === 1 ? "" : "s"}`} label="streak" />
                      <Tile value={num(d.code.lines)} label={`lines in ${num(d.code.files)} files`} />
                    </div>
                    {g.last_commit && <p className="hint">Last saved: {g.last_commit.subject}</p>}
                    <div className="dv-heat" role="img" aria-label={`Calendar of saved versions for the last year: ${g.commits_last_year} versions`}>
                      <div className="dv-heat-months" style={{ gridTemplateColumns: cols }}>
                        {map.months.map((mo) => (
                          <span key={mo.col} style={{ gridColumn: mo.col + 1 }}>
                            {mo.label}
                          </span>
                        ))}
                      </div>
                      <div className="dv-heat-grid" style={{ gridTemplateColumns: cols }}>
                        {map.weeks.map((week, w) =>
                          week.map((cell, r) =>
                            cell ? (
                              <span
                                key={`${w}-${r}`}
                                className={`dv-cell l${cell.level}`}
                                style={{ gridColumn: w + 1, gridRow: r + 1 }}
                                title={`${cell.day}: ${cell.count} saved version${cell.count === 1 ? "" : "s"}`}
                              />
                            ) : null,
                          ),
                        )}
                      </div>
                    </div>
                  </>
                )}
              </>
            ),
          },
          {
            id: "work",
            label: "Work",
            body: (
              <>
                {d.tests.runs > 0 && (
                  <div className="dv-tiles">
                    <Tile value={`${Math.round((d.tests.pass_rate ?? 0) * 100)}%`} label={`of ${d.tests.runs} test runs passed`} />
                  </div>
                )}
                <Bars rows={tasks.map((t) => ({ ...t, name: STATUS[t.name] ?? t.name }))} empty="No tasks yet." />
                <Bars rows={d.deployments} empty="" />
              </>
            ),
          },
          {
            id: "ai",
            label: "AI",
            body:
              m.calls === 0 && d.agent_total === 0 ? (
                <p className="hint">No AI activity yet.</p>
              ) : (
                <>
                  <div className="dv-tiles">
                    <Tile value={num(m.calls)} label="requests" />
                    {m.errors > 0 && <Tile value={num(m.errors)} label="failed" />}
                    {m.cost_estimate !== null && <Tile value={`$${m.cost_estimate.toFixed(4)}`} label="estimated cost" />}
                    {d.agent_total > 0 && <Tile value={num(d.agent_total)} label="helper actions" />}
                  </div>
                  <Bars rows={m.by_model} unit="requests" empty="" />
                </>
              ),
          },
        ]}
      />
    </>
  );
}
