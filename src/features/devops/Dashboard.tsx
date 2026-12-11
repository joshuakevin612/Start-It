import { useMemo } from "react";
import { devopsApi, type Named } from "../../ipc/devops";
import { useStore } from "../../store";
import { usePoll } from "./hooks";
import { ago, heatmap, lastDays, localDay, percent } from "./lib";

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

const ORDER = ["todo", "doing", "verifying", "review", "done"];

export default function Dashboard({ workspaceId }: { workspaceId: string }) {
  const say = useStore((s) => s.say);
  const { data: d, reload } = usePoll(() => devopsApi.dashboard(workspaceId), null);
  const today = localDay(new Date());
  const map = useMemo(() => (d ? heatmap(d.git.days, today) : null), [d, today]);
  const agentDays = useMemo(() => (d ? lastDays(d.agent_days, 30, today) : []), [d, today]);
  if (!d || !map) return <p className="hint">Reading git history and counting code…</p>;

  const g = d.git;
  const agentMax = Math.max(1, ...agentDays.map((x) => x.count));
  const tasks: Named[] = [...d.tasks].sort((a, b) => ORDER.indexOf(a.name) - ORDER.indexOf(b.name));
  const m = d.models;
  const cols = `repeat(${map.weeks.length}, 12px)`;

  return (
    <>
      <div className="dv-head">
        <h2>Dashboard</h2>
        <button onClick={() => void reload().then(() => say("Refreshed"))}>Refresh</button>
      </div>
      <p className="hint">
        {d.root}
        {d.branch && ` · branch ${d.branch}`}. Everything here is counted from your repository and StartIt's own records;
        empty means nothing has happened yet.
      </p>

      <h2>Git activity</h2>
      {!g.is_repo ? (
        <p className="hint">This folder is not a git repository, so there is no commit history. Initialise one from the Git view.</p>
      ) : g.total_commits === 0 ? (
        <p className="hint">No commits yet.</p>
      ) : (
        <>
          <div className="dv-tiles">
            <Tile value={num(g.total_commits)} label="Commits on this branch" />
            <Tile value={num(g.commits_last_year)} label="Commits in the last year" />
            <Tile
              value={`${g.current_streak} day${g.current_streak === 1 ? "" : "s"}`}
              label="Current streak"
              title="Consecutive days with a commit, ending today or yesterday"
            />
            <Tile value={`${g.longest_streak} day${g.longest_streak === 1 ? "" : "s"}`} label="Longest streak" />
            <Tile
              value={g.last_commit ? ago(g.last_commit.at * 1000) : "–"}
              label={g.last_commit ? `Last: ${g.last_commit.subject}` : "Last commit"}
              title={g.last_commit?.hash}
            />
          </div>
          <div className="dv-heat" role="img" aria-label={`Commit heatmap for the last year: ${g.commits_last_year} commits`}>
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
                      title={`${cell.day}: ${cell.count} commit${cell.count === 1 ? "" : "s"}`}
                    />
                  ) : null,
                ),
              )}
            </div>
            <div className="dv-heat-legend hint">
              Less
              {[0, 1, 2, 3, 4].map((l) => (
                <span key={l} className={`dv-cell l${l}`} />
              ))}
              More
            </div>
          </div>
          <h3>Authors in the last year</h3>
          <Bars rows={g.authors} unit="commits" empty="No commits in the last year." />
          {g.history_capped && <p className="hint">Only the most recent commits were read; totals for older history are lower bounds.</p>}
        </>
      )}

      <h2>Code</h2>
      {d.code.files === 0 ? (
        <p className="hint">No text files found in this folder.</p>
      ) : (
        <>
          <div className="dv-tiles">
            <Tile value={num(d.code.files)} label="Files" />
            <Tile value={num(d.code.lines)} label="Lines" />
          </div>
          <Bars rows={d.code.by_ext.map((e) => ({ name: `${e.ext} (${num(e.files)} files)`, count: e.lines }))} unit="lines" empty="" />
          <p className="hint">
            Respects .gitignore; skipped {num(d.code.binary_skipped)} binary and {num(d.code.large_skipped)} files over 1 MB.
            {d.code.capped && " Stopped at 20,000 files, so these are lower bounds."}
          </p>
        </>
      )}

      <div className="dv-two">
        <div>
          <h2>Tasks</h2>
          <Bars rows={tasks} empty="No tasks yet. Add one on the Board." />
        </div>
        <div>
          <h2>Tests (last 30 days)</h2>
          {d.tests.runs === 0 ? (
            <p className="hint">No test runs recorded yet. Run them from the Tests page.</p>
          ) : (
            <div className="dv-tiles">
              <Tile
                value={`${Math.round((d.tests.pass_rate ?? 0) * 100)}%`}
                label={`Pass rate (${d.tests.passed} of ${d.tests.runs} runs)`}
              />
            </div>
          )}
        </div>
      </div>

      <h2>Agent activity (last 30 days, all folders)</h2>
      {d.agent_total === 0 ? (
        <p className="hint">No agent has done anything yet.</p>
      ) : (
        <>
          <div className="dv-spark" role="img" aria-label={`${d.agent_total} agent actions in the last 30 days`}>
            {agentDays.map((x) => (
              <span
                key={x.day}
                title={`${x.day}: ${x.count} action${x.count === 1 ? "" : "s"}`}
                style={{ height: `${Math.max(x.count ? 8 : 2, percent(x.count, agentMax))}%` }}
                className={x.count ? "on" : ""}
              />
            ))}
          </div>
          <h3>Top actions ({num(d.agent_total)} in total)</h3>
          <Bars rows={d.agent_actions} empty="" />
        </>
      )}

      <div className="dv-two">
        <div>
          <h2>Model usage (last 30 days)</h2>
          {m.calls === 0 ? (
            <p className="hint">No model calls yet.</p>
          ) : (
            <>
              <div className="dv-tiles">
                <Tile value={num(m.calls)} label="Calls" />
                <Tile value={num(m.errors)} label="Failed calls" />
                <Tile
                  value={num(m.input_tokens + m.output_tokens)}
                  label="Tokens reported"
                  title={`${num(m.input_tokens)} in, ${num(m.output_tokens)} out; calls that did not report tokens add nothing`}
                />
                <Tile
                  value={m.cost_estimate === null ? "–" : `$${m.cost_estimate.toFixed(4)}`}
                  label={m.cost_estimate === null ? "No prices set, so no cost estimate" : `Estimated cost (${m.priced_calls} of ${m.calls} calls priced)`}
                  title="An estimate from the per-million-token prices you entered in Settings"
                />
              </div>
              <Bars rows={m.by_model} unit="calls" empty="" />
            </>
          )}
        </div>
        <div>
          <h2>Deployments (last 30 days)</h2>
          <Bars rows={d.deployments} empty="No deployments recorded yet." />
        </div>
      </div>
    </>
  );
}
