import { useCallback, useEffect, useState } from "react";
import { api, type Change, type Commit } from "../ipc";
import { useStore } from "../store";

export default function Git() {
  const { workspace, git, gitError, refresh, openDiff, fail, say } = useStore();
  const [message, setMessage] = useState("");
  const [log, setLog] = useState<Commit[]>([]);
  const [busy, setBusy] = useState(false);

  const loadLog = useCallback(() => {
    if (workspace && git?.is_repo) api.gitLog(workspace.id).then(setLog, fail);
    else setLog([]);
  }, [workspace, git, fail]);
  useEffect(loadLog, [loadLog]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
    } catch (e) {
      fail(e);
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  if (!workspace || !git?.is_repo)
    return (
      <>
        <header className="panel-header">Source Control</header>
        <div className="panel-body pad">
          <p className="hint">
            {!workspace ? "Open a folder first." : (gitError ?? "This folder is not a git repository.")}
          </p>
          {workspace && git && (
            <button className="primary" disabled={busy} onClick={() => void run(() => api.gitInit(workspace.id))}>
              Initialize repository
            </button>
          )}
        </div>
      </>
    );

  const staged = git.changes.filter((c) => c.index !== "." && c.index !== "?");
  const unstaged = git.changes.filter((c) => c.worktree !== ".");

  const list = (title: string, changes: Change[], isStaged: boolean) => (
    <>
      <h4>
        {title} ({changes.length})
      </h4>
      {changes.map((c) => (
        <div className="row" key={c.path}>
          <button className="row-main" title={c.path} onClick={() => void openDiff(c.path, isStaged)}>
            <span className="status">{isStaged ? c.index : c.worktree === "?" ? "U" : c.worktree}</span>
            {c.path}
          </button>
          <button
            className="row-action always"
            disabled={busy}
            title={isStaged ? "Unstage" : "Stage"}
            aria-label={`${isStaged ? "Unstage" : "Stage"} ${c.path}`}
            onClick={() => void run(() => (isStaged ? api.gitUnstage : api.gitStage)(workspace.id, c.path))}
          >
            {isStaged ? "−" : "+"}
          </button>
        </div>
      ))}
    </>
  );

  return (
    <>
      <header className="panel-header">
        <span>Source Control · {git.branch}</span>
        <button onClick={() => void refresh()} title="Refresh" aria-label="Refresh">
          ↻
        </button>
      </header>
      <div className="panel-form">
        <textarea rows={3} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Commit message" />
        <button
          className="primary"
          disabled={busy || !message.trim() || staged.length === 0}
          onClick={() =>
            void run(async () => {
              const hash = await api.gitCommit(workspace.id, message);
              setMessage("");
              say(`Committed ${hash}`);
            })
          }
        >
          Commit {staged.length} file{staged.length === 1 ? "" : "s"}
        </button>
      </div>
      <div className="panel-body">
        {list("Staged", staged, true)}
        {list("Changes", unstaged, false)}
        <h4>History</h4>
        {log.map((c) => (
          <div className="commit" key={c.hash} title={`${c.author}, ${new Date(c.at * 1000).toLocaleString()}`}>
            <code>{c.hash}</code> {c.subject}
          </div>
        ))}
      </div>
    </>
  );
}
