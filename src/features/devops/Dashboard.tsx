import { useMemo } from "react";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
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

const STATUS: Record<string, string> = { todo: "To do", doing: "Doing", verifying: "Tests running", review: "Waiting for review", done: "Done" };
const ORDER = ["todo", "doing", "verifying", "review", "done"];

export default function Dashboard({ workspaceId }: { workspaceId: string }) {
  const say = useStore((s) => s.say);
  const { data: d, reload } = usePoll(() => devopsApi.dashboard(workspaceId), null);
  const today = localDay(new Date());
  const map = useMemo(() => (d ? heatmap(d.git.days, today) : null), [d, today]);
  const agentDays = useMemo(() => (d ? lastDays(d.agent_days, 30, today) : []), [d, today]);
  if (!d || !map) return <p className="hint">Counting your project's files and saved versions…</p>;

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
      <HowTo
        id="dashboard"
        what="A set of numbers about your project: how often you saved versions, how much code there is, how tasks and tests are going, and what the AI cost. All of it is counted from real activity, never invented."
        steps={[
          "Read it from the top. A section that says “No … yet” just means nothing has happened there yet.",
          "Click Refresh to count again after you have done some work.",
          "To make numbers appear: save versions on the Git page, add tasks on the Board, run tests on the Tests page.",
        ]}
      />
      <p className="hint">
        {d.root}
        {d.branch && ` · branch ${d.branch}`}. Counted from your project's saved versions and StartIt's own records.
      </p>

      <h2>Saved versions over time</h2>
      {!g.is_repo ? (
        <p className="hint">This folder is not keeping saved versions yet, so there is no history to show. Open the Git page (in the left bar) and click “Start saving versions of this folder”.</p>
      ) : g.total_commits === 0 ? (
        <p className="hint">No version has been saved yet. Save one on the Git page and it will show up here.</p>
      ) : (
        <>
          <div className="dv-tiles">
            <Tile value={num(g.total_commits)} label="Versions saved on this branch" />
            <Tile value={num(g.commits_last_year)} label="Versions saved in the last year" />
            <Tile
              value={`${g.current_streak} day${g.current_streak === 1 ? "" : "s"}`}
              label="Current streak (days in a row)"
              title="Days in a row with at least one saved version, ending today or yesterday"
            />
            <Tile value={`${g.longest_streak} day${g.longest_streak === 1 ? "" : "s"}`} label="Longest streak" />
            <Tile
              value={g.last_commit ? ago(g.last_commit.at * 1000) : "–"}
              label={g.last_commit ? `Last saved: ${g.last_commit.subject}` : "Last saved version"}
              title={g.last_commit?.hash}
            />
          </div>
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
            <div className="dv-heat-legend hint">
              Less
              {[0, 1, 2, 3, 4].map((l) => (
                <span key={l} className={`dv-cell l${l}`} />
              ))}
              More
            </div>
          </div>
          <h3>Who saved versions in the last year</h3>
          <Bars rows={g.authors} unit="versions" empty="No versions were saved in the last year." />
          {g.history_capped && <p className="hint">Only the most recent versions were read, so older totals are at least this much.</p>}
        </>
      )}

      <h2>Size of your code</h2>
      {d.code.files === 0 ? (
        <p className="hint">No text files were found in this folder yet, so there is nothing to count.</p>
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
          <Bars rows={tasks.map((t) => ({ ...t, name: STATUS[t.name] ?? t.name }))} empty="No tasks yet. Add one on the Board page." />
        </div>
        <div>
          <h2>Test results (last 30 days)</h2>
          {d.tests.runs === 0 ? (
            <p className="hint">No tests have been run yet. Run them from the Tests page.</p>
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

      <h2>What your <Term k="agent">AI helpers</Term> did (last 30 days, all projects)</h2>
      {d.agent_total === 0 ? (
        <p className="hint">No AI helper has done anything yet. Start one on the Agents page.</p>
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
          <h2>AI usage (last 30 days)</h2>
          {m.calls === 0 ? (
            <p className="hint">Nothing has been sent to an AI yet.</p>
          ) : (
            <>
              <div className="dv-tiles">
                <Tile value={num(m.calls)} label="Requests" />
                <Tile value={num(m.errors)} label="Failed requests" />
                <Tile
                  value={num(m.input_tokens + m.output_tokens)}
                  label="Pieces of text used"
                  title={`${num(m.input_tokens)} sent in, ${num(m.output_tokens)} written back. Requests that did not report this add nothing. These pieces of words (tokens) are what AI companies charge by.`}
                />
                <Tile
                  value={m.cost_estimate === null ? "–" : `$${m.cost_estimate.toFixed(4)}`}
                  label={m.cost_estimate === null ? "No prices entered, so no cost estimate" : `Estimated cost (${m.priced_calls} of ${m.calls} requests priced)`}
                  title="An estimate, worked out from the prices you entered on the Keys page (under Advanced). Your real bill is on the AI company's website."
                />
              </div>
              <Bars rows={m.by_model} unit="requests" empty="" />
            </>
          )}
        </div>
        <div>
          <h2>Website publishes (last 30 days)</h2>
          <Bars rows={d.deployments} empty="Nothing has been published yet. Use the Deploy page." />
        </div>
      </div>
    </>
  );
}
