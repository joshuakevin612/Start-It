import { useCallback, useEffect, useState, type FormEvent } from "react";
import { devopsApi, type Deployment, type LogLine, type VercelProject } from "../../ipc/devops";
import { useStore } from "../../store";
import { copy, useAct, usePoll } from "./hooks";
import { ago, when } from "./lib";

const FINAL = (state: string) => !["QUEUED", "INITIALIZING", "BUILDING"].includes(state);
const tone = (state: string) => (state === "READY" ? "ok" : state === "ERROR" || state === "CANCELED" ? "warn" : "");

export default function Deploy({ workspaceId }: { workspaceId: string }) {
  const { fail, say } = useStore();
  const { data: state, reload } = usePoll(() => devopsApi.vercel(workspaceId), null);
  const act = useAct(reload);
  const [token, setToken] = useState("");
  const [team, setTeam] = useState("");
  const [overview, setOverview] = useState<Awaited<ReturnType<typeof devopsApi.vercelOverview>> | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  useEffect(() => setTeam(state?.team ?? ""), [state?.team]);

  const connected = state?.connected ?? false;
  const loadOverview = useCallback(() => {
    setLoadingOverview(true);
    devopsApi
      .vercelOverview()
      .then(setOverview, fail)
      .finally(() => setLoadingOverview(false));
  }, [fail]);
  useEffect(() => {
    if (connected) loadOverview();
    else setOverview(null);
  }, [connected, state?.team, loadOverview]);

  if (!state) return <p className="hint">Loading…</p>;

  const connect = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      const account = await devopsApi.vercelConnect(token, team);
      setToken("");
      say(`Connected to Vercel as ${account.username}`);
    });
  };

  if (!connected) {
    return (
      <>
        <h2>Deploy</h2>
        <p className="hint">
          Connect your Vercel account to see projects and deployments, read build logs, and redeploy from here. Create a token at
          vercel.com/account/tokens and paste it below. It is checked with Vercel, then stored in the Windows Credential Manager;
          it is never shown again or given to the page.
        </p>
        <form className="agent-form" onSubmit={connect}>
          <label className="wide">
            Access token
            <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
          </label>
          <label>
            Team ID (optional)
            <input value={team} onChange={(e) => setTeam(e.target.value)} placeholder="team_…" />
          </label>
          <button className="primary" disabled={!token.trim()}>
            Connect
          </button>
        </form>
      </>
    );
  }

  return (
    <>
      <h2>Deploy</h2>
      <div className="dv-row">
        <span>
          {overview ? (
            <>
              Connected as <b>{overview.account.username}</b>
            </>
          ) : loadingOverview ? (
            "Checking the connection…"
          ) : (
            "Connected"
          )}
        </span>
        <button onClick={loadOverview} disabled={loadingOverview}>
          Refresh
        </button>
        <button onClick={() => void act(() => devopsApi.vercelDisconnect())}>Disconnect and delete token</button>
      </div>
      <form
        className="agent-form"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => devopsApi.vercelSetTeam(team)).then((ok) => ok && say("Team saved"));
        }}
      >
        <label>
          Team ID
          <input value={team} onChange={(e) => setTeam(e.target.value)} placeholder="empty for your personal account" />
        </label>
        <button disabled={team.trim() === state.team}>Save team</button>
      </form>

      {overview && (
        <Projects workspaceId={workspaceId} projects={overview.projects} linkedId={state.linked?.id ?? null} onLinked={reload} />
      )}
    </>
  );
}

function Projects({ workspaceId, projects, linkedId, onLinked }: { workspaceId: string; projects: VercelProject[]; linkedId: string | null; onLinked: () => Promise<void> }) {
  const { fail, say } = useStore();
  const [selected, setSelected] = useState<string | null>(linkedId);
  const project = projects.find((p) => p.id === selected) ?? null;

  async function link(p: VercelProject) {
    try {
      await devopsApi.vercelLink(workspaceId, { id: p.id, name: p.name });
      await onLinked();
      say(`${p.name} is now linked to this folder`);
    } catch (e) {
      fail(e);
    }
  }

  return (
    <>
      <h2>Projects</h2>
      {projects.length === 0 ? (
        <p className="hint">This account has no projects yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Project</th>
              <th>Framework</th>
              <th>Production URL</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {projects.map((p) => (
              <tr key={p.id} className={p.id === selected ? "dv-selected" : undefined}>
                <td>
                  {p.name} {p.id === linkedId && <span className="dv-badge">linked to this folder</span>}
                </td>
                <td>{p.framework ?? "–"}</td>
                <td>
                  {p.production_urls.length === 0 ? (
                    <span className="hint">none reported</span>
                  ) : (
                    p.production_urls.map((u) => (
                      <div key={u}>
                        {u}{" "}
                        <button className="link" onClick={() => void copy(u, say)}>
                          Copy
                        </button>
                      </div>
                    ))
                  )}
                </td>
                <td className="actions">
                  <button onClick={() => setSelected(p.id)}>Deployments</button>
                  {p.id !== linkedId && <button onClick={() => void link(p)}>Link to this folder</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {project && <Deployments key={project.id} workspaceId={workspaceId} project={project} />}
    </>
  );
}

function Deployments({ workspaceId, project }: { workspaceId: string; project: VercelProject }) {
  const { ask, say } = useStore();
  const [rows, setRows] = useState<Deployment[] | null>(null);
  const [logs, setLogs] = useState<{ id: string; lines: LogLine[] } | null>(null);
  const { data, reload } = usePoll(() => devopsApi.vercelDeployments(workspaceId, project.id), null);
  const act = useAct(reload);
  useEffect(() => {
    if (data) setRows(data);
  }, [data]);

  // Builds in progress are refreshed until they finish.
  const building = rows?.filter((d) => !FINAL(d.state)).map((d) => d.id) ?? [];
  useEffect(() => {
    if (building.length === 0) return;
    const timer = window.setInterval(() => void reload().catch(() => {}), 5000);
    return () => window.clearInterval(timer);
  }, [building.join(","), reload]);

  async function showLogs(id: string) {
    await act(async () => setLogs({ id, lines: await devopsApi.vercelLogs(id) }));
  }

  async function redeploy(d: Deployment) {
    const production = d.target === "production";
    const target = production ? "production" : "a preview";
    const ok = await ask(`Redeploy ${project.name} to ${target}? This builds ${d.id} again on Vercel${production ? " and replaces what visitors see" : ""}.`, {
      confirmLabel: production ? "Redeploy to production" : "Redeploy preview",
    });
    if (ok === null) return;
    if (await act(() => devopsApi.vercelRedeploy(workspaceId, d.id, project.name, production))) say("Redeploy started");
  }

  return (
    <>
      <h2>Deployments of {project.name}</h2>
      {!rows ? (
        <p className="hint">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="hint">No deployments yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>State</th>
              <th>Target</th>
              <th>Created</th>
              <th>URL</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.id}>
                <td className={tone(d.state)}>{d.state}</td>
                <td>{d.target ?? "preview"}</td>
                <td title={d.created_at ? when(d.created_at) : ""}>{d.created_at ? ago(d.created_at) : "–"}</td>
                <td>
                  {d.url ? (
                    <>
                      {d.url}{" "}
                      <button className="link" onClick={() => void copy(d.url!, say)}>
                        Copy
                      </button>
                    </>
                  ) : (
                    "–"
                  )}
                </td>
                <td className="actions">
                  <button onClick={() => void showLogs(d.id)}>Build log</button>
                  <button disabled={!FINAL(d.state)} onClick={() => void redeploy(d)}>
                    Redeploy
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {building.length > 0 && <p className="hint" role="status">Updating every few seconds while a build is running…</p>}
      {logs && (
        <>
          <h3>Build log of {logs.id}</h3>
          {logs.lines.length === 0 ? (
            <p className="hint">Vercel has no log lines for this deployment yet.</p>
          ) : (
            <pre className="note dv-output">{logs.lines.map((l) => l.text).join("\n")}</pre>
          )}
          <button onClick={() => void showLogs(logs.id)}>Reload log</button>
        </>
      )}
    </>
  );
}
