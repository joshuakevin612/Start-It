import { useCallback, useEffect, useState } from "react";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import KeysLink from "../KeysLink";
import { goTo } from "../../nav";
import { devopsApi, type Deployment, type LogLine, type VercelProject } from "../../ipc/devops";
import { useStore } from "../../store";
import { copy, useAct, usePoll } from "./hooks";
import { ago, when } from "./lib";

const FINAL = (state: string) => !["QUEUED", "INITIALIZING", "BUILDING"].includes(state);
const STATE_LABEL: Record<string, string> = {
  READY: "Live",
  BUILDING: "Being built",
  QUEUED: "Waiting to start",
  INITIALIZING: "Starting",
  ERROR: "Failed",
  CANCELED: "Cancelled",
};
const tone = (state: string) => (state === "READY" ? "ok" : state === "ERROR" || state === "CANCELED" ? "warn" : "");

const help = (
  <HowTo
    id="deploy"
    what={
      <>
        Shows your websites on <Term k="vercel">Vercel</Term>, the company that puts them on the internet. You can see each <Term k="deployment">published version</Term>, read why one failed and publish it again.
      </>
    }
    steps={[
      "If you have not connected Vercel yet, click “Add it on the Keys page” and follow the steps there.",
      "Come back and click “Link to this folder” on the Vercel project that belongs to this project.",
      "Click “Versions” on a project to see every time it was published, and “Build log” to see what went wrong in a failed one.",
      "To put your landing page online, use the Publish section on the Landing page (in Launchpad). That is simpler.",
    ]}
  />
);

export default function Deploy({ workspaceId }: { workspaceId: string }) {
  const { fail } = useStore();
  const { data: state, reload } = usePoll(() => devopsApi.vercel(workspaceId), null);
  const [overview, setOverview] = useState<Awaited<ReturnType<typeof devopsApi.vercelOverview>> | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);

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

  if (!connected) {
    return (
      <>
        <h2>Deploy</h2>
        {help}
        <p className="hint">
          Connect your Vercel account to see your websites, read why a publish failed and publish again from here.
        </p>
        <KeysLink what="Your Vercel connection">Vercel is not connected yet.</KeysLink>
      </>
    );
  }

  return (
    <>
      <h2>Deploy</h2>
      {help}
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
        <button onClick={() => goTo("keys")}>Change this on the Keys page</button>
      </div>
      <p className="hint">
        Your Vercel <Term k="token">token</Term> and <Term k="team">team ID</Term> are changed on the Keys page.{state.team ? ` Team in use: ${state.team}.` : ""}
      </p>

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
      say(`${p.name} is now linked to this project folder`);
    } catch (e) {
      fail(e);
    }
  }

  return (
    <>
      <h2>Projects</h2>
      {projects.length === 0 ? (
        <p className="hint">Your Vercel account has no websites yet. Publish your landing page from the Landing page in Launchpad and it will appear here.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Website</th>
              <th><Term k="framework">Built with</Term></th>
              <th>Public address</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {projects.map((p) => (
              <tr key={p.id} className={p.id === selected ? "dv-selected" : undefined}>
                <td>
                  {p.name} {p.id === linkedId && <span className="dv-badge">linked to this project folder</span>}
                </td>
                <td>{p.framework ?? "–"}</td>
                <td>
                  {p.production_urls.length === 0 ? (
                    <span className="hint">none yet</span>
                  ) : (
                    p.production_urls.map((u) => (
                      <div key={u}>
                        {u}{" "}
                        <button className="link" onClick={() => void copy(u, say)}>
                          Copy address
                        </button>
                      </div>
                    ))
                  )}
                </td>
                <td className="actions">
                  <button onClick={() => setSelected(p.id)}>Versions</button>
                  {p.id !== linkedId && <button onClick={() => void link(p)}>Link to this project folder</button>}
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
    const ok = await ask(
      production
        ? `Publish "${project.name}" again? This puts this version on the public internet and replaces what visitors see now.`
        : `Rebuild "${project.name}" as a private test copy? Visitors do not see test copies.`,
      { confirmLabel: production ? "Publish again to the public site" : "Rebuild the test copy" },
    );
    if (ok === null) return;
    if (await act(() => devopsApi.vercelRedeploy(workspaceId, d.id, project.name, production))) say("Publishing again. This can take a minute.");
  }

  return (
    <>
      <h2>Published versions of {project.name}</h2>
      {!rows ? (
        <p className="hint">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="hint">This website has never been published.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Status</th>
              <th>Kind</th>
              <th>When</th>
              <th>Address</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.id}>
                <td className={tone(d.state)} title={d.state}>{STATE_LABEL[d.state] ?? d.state}</td>
                <td>{d.target === "production" ? "Public site" : "Test copy"}</td>
                <td title={d.created_at ? when(d.created_at) : ""}>{d.created_at ? ago(d.created_at) : "–"}</td>
                <td>
                  {d.url ? (
                    <>
                      {d.url}{" "}
                      <button className="link" onClick={() => void copy(d.url!, say)}>
                        Copy address
                      </button>
                    </>
                  ) : (
                    "–"
                  )}
                </td>
                <td className="actions">
                  <button onClick={() => void showLogs(d.id)}>Show build log</button>
                  <button disabled={!FINAL(d.state)} onClick={() => void redeploy(d)}>
                    Publish again
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {building.length > 0 && <p className="hint" role="status">A version is being built. This list updates by itself every few seconds…</p>}
      {logs && (
        <>
          <h3><Term k="buildlog">Build log</Term> of {logs.id}</h3>
          {logs.lines.length === 0 ? (
            <p className="hint">Vercel has not written any log lines for this version yet.</p>
          ) : (
            <pre className="note dv-output">{logs.lines.map((l) => l.text).join("\n")}</pre>
          )}
          <button onClick={() => void showLogs(logs.id)}>Reload the log</button>
        </>
      )}
    </>
  );
}
