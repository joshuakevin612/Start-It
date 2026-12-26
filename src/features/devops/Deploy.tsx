import { useCallback, useEffect, useState } from "react";
import Fold from "../../components/Fold";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import { goTo } from "../../nav";
import { devopsApi, type Deployment, type LogLine, type VercelProject } from "../../ipc/devops";
import { useStore } from "../../store";
import PageBar from "../journey/PageBar";
import { copy, useAct, usePoll } from "./hooks";
import { ago, when } from "./lib";

const FINAL = (state: string) => !["QUEUED", "INITIALIZING", "BUILDING"].includes(state);
const STATE_LABEL: Record<string, string> = {
  READY: "Worked",
  BUILDING: "Being published",
  QUEUED: "Waiting to start",
  INITIALIZING: "Starting",
  ERROR: "Did not work",
  CANCELED: "Cancelled",
};
const tone = (state: string) => (state === "READY" ? "ok" : state === "ERROR" ? "warn" : "quiet");
const bare = (url: string) => url.replace(/^https?:\/\//, "");

export default function Deploy({ workspaceId }: { workspaceId: string }) {
  const { fail } = useStore();
  const { data: state, reload } = usePoll(() => devopsApi.vercel(workspaceId), null);
  const [projects, setProjects] = useState<VercelProject[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);

  const connected = state?.connected ?? false;
  const load = useCallback(() => {
    setLoading(true);
    devopsApi
      .vercelOverview()
      .then((o) => setProjects(o.projects), fail)
      .finally(() => setLoading(false));
  }, [fail]);
  useEffect(() => {
    if (connected) load();
    else setProjects(null);
  }, [connected, state?.team, load]);

  const linkedId = state?.linked?.id ?? null;
  const current = projects?.find((p) => p.id === (picked ?? linkedId)) ?? projects?.[0] ?? null;

  return (
    <>
      <PageBar title="Websites" note={loading ? "Loading…" : undefined}>
        {connected && (
          <button disabled={loading} onClick={load}>
            Refresh
          </button>
        )}
        <HowTo
          id="deploy"
          what={
            <>
              Every website in your <Term k="vercel">Vercel</Term> account, and each time it was published.
            </>
          }
          steps={["Pick a website on the left.", "Open one of its versions to see what went wrong, or to publish it again.", "To write and publish a new website, use the Website page instead."]}
        />
      </PageBar>
      {!state ? null : !connected ? (
        <div className="panel blank grow">
          <p>Connect Vercel to see your websites</p>
          <button className="primary" onClick={() => goTo("keys")}>
            Connect Vercel
          </button>
        </div>
      ) : !projects ? null : projects.length === 0 ? (
        <div className="panel blank grow">
          <p>No websites yet</p>
          <button className="primary" onClick={() => goTo("landing")}>
            Make a website
          </button>
        </div>
      ) : (
        <div className="split">
          <nav className="panel looks" aria-label="Your websites">
            {projects.map((p) => (
              <button key={p.id} className="lp-chip" aria-pressed={p.id === current?.id} onClick={() => setPicked(p.id)}>
                {p.name}
              </button>
            ))}
          </nav>
          {current && <Site key={current.id} workspaceId={workspaceId} project={current} linked={current.id === linkedId} onLinked={reload} />}
        </div>
      )}
    </>
  );
}

function Site({ workspaceId, project, linked, onLinked }: { workspaceId: string; project: VercelProject; linked: boolean; onLinked: () => Promise<void> }) {
  const { ask, say, fail } = useStore();
  const [logs, setLogs] = useState<{ id: string; lines: LogLine[] } | null>(null);
  const { data: rows, reload } = usePoll(() => devopsApi.vercelDeployments(workspaceId, project.id), null);
  const act = useAct(reload);

  // Versions being published are refreshed until they finish.
  const building = (rows?.filter((d) => !FINAL(d.state)) ?? []).map((d) => d.id).join(",");
  useEffect(() => {
    if (!building) return;
    const timer = window.setInterval(() => void reload().catch(() => {}), 5000);
    return () => window.clearInterval(timer);
  }, [building, reload]);

  async function link() {
    try {
      await devopsApi.vercelLink(workspaceId, { id: project.id, name: project.name });
      await onLinked();
      say(`${project.name} now belongs to this folder`);
    } catch (e) {
      fail(e);
    }
  }

  async function again(d: Deployment) {
    const live = d.target === "production";
    const ok = await ask(live ? `Publish this version of ${project.name} again? Visitors see it instead of the current one.` : `Make this private test copy of ${project.name} again? Visitors do not see test copies.`, {
      confirmLabel: live ? "Publish it" : "Make the test copy",
    });
    if (ok !== null && (await act(() => devopsApi.vercelRedeploy(workspaceId, d.id, project.name, live)))) say("On its way. This can take a minute.");
  }

  const address = project.production_urls[0];
  return (
    <section className="panel">
      <header className="panel-head">
        <h2>{project.name}</h2>
        <div className="actions">
          {linked ? <span className="quiet">Belongs to this folder</span> : <button onClick={() => void link()}>Use for this folder</button>}
        </div>
      </header>
      {address ? (
        <div className="site-address">
          <span>{bare(address)}</span>
          <button onClick={() => void copy(address, say)}>Copy address</button>
        </div>
      ) : (
        <p className="hint">It has no public address yet.</p>
      )}
      <h3>Each time it was published</h3>
      {!rows ? (
        <p className="hint">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="hint">Never published.</p>
      ) : (
        rows.map((d) => (
          <Fold
            key={d.id}
            title={d.created_at ? ago(d.created_at) : "Not sure when"}
            tag={
              <span className={tone(d.state)} title={d.created_at ? when(d.created_at) : ""}>
                {d.target !== "production" && "Test copy, "}
                {d.target === "production" ? (STATE_LABEL[d.state] ?? "Not known") : (STATE_LABEL[d.state] ?? "not known").toLowerCase()}
              </span>
            }
          >
            {d.url && <p className="hint">{bare(d.url)}</p>}
            <div className="actions">
              <button disabled={!FINAL(d.state)} onClick={() => void again(d)}>
                Publish again
              </button>
              <button className="plain" onClick={() => void act(async () => setLogs({ id: d.id, lines: await devopsApi.vercelLogs(d.id) }))}>
                {d.state === "ERROR" ? "What went wrong?" : "What happened"}
              </button>
              {d.url && (
                <button className="plain" onClick={() => void copy(d.url!, say)}>
                  Copy address
                </button>
              )}
            </div>
            {logs?.id === d.id && (logs.lines.length === 0 ? <p className="hint">Vercel left no messages about this one.</p> : <pre className="note output">{logs.lines.map((l) => l.text).join("\n")}</pre>)}
          </Fold>
        ))
      )}
    </section>
  );
}
