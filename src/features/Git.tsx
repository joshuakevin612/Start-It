import { useCallback, useEffect, useState } from "react";
import HowTo from "../components/HowTo";
import { NeedFolder } from "../components/EmptyState";
import Term from "../components/Term";
import { plainError } from "../lib/errors";
import { api, type Change, type Commit } from "../ipc";
import { useStore } from "../store";

const help = (
  <HowTo
    id="git"
    what={
      <>
        Keeps <Term k="git">saved versions</Term> of your project, like checkpoints in a game. You can always see what changed and when.
      </>
    }
    steps={[
      <>Edit your files as usual. Changed files appear under “Changed files”.</>,
      <>Click the + next to a file to mark it <Term k="staged">ready to save</Term>. Click a file name to see exactly what changed.</>,
      <>Type a short note about what you did (for example “Added the sign-up form”).</>,
      <>Click “Save a version”. A <Term k="commit">version</Term> is added to the History list.</>,
    ]}
  />
);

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
        <header className="panel-header">Saved versions (Git)</header>
        <div className="panel-body">
          {help}
          {!workspace ? (
            <NeedFolder what="There is no project to keep versions of yet." pad />
          ) : (
            <div className="empty-state pad">
              <p>
                {gitError
                  ? `${plainError(gitError).message}`
                  : "This folder is not keeping saved versions yet. Start it now: nothing in your files changes, StartIt just begins keeping track."}
              </p>
              {git && (
                <button className="primary" disabled={busy} onClick={() => void run(() => api.gitInit(workspace.id))}>
                  Start saving versions of this folder
                </button>
              )}
            </div>
          )}
        </div>
      </>
    );

  const staged = git.changes.filter((c) => c.index !== "." && c.index !== "?");
  const unstaged = git.changes.filter((c) => c.worktree !== ".");

  const list = (title: string, empty: string, changes: Change[], isStaged: boolean) => (
    <>
      <h4>
        {title} ({changes.length})
      </h4>
      {changes.length === 0 && <p className="hint pad">{empty}</p>}
      {changes.map((c) => (
        <div className="row" key={c.path}>
          <button className="row-main" title={`${c.path}. Click to see what changed.`} onClick={() => void openDiff(c.path, isStaged)}>
            <span className="status">{isStaged ? c.index : c.worktree === "?" ? "U" : c.worktree}</span>
            {c.path}
          </button>
          <button
            className="row-action always"
            disabled={busy}
            title={isStaged ? "Take this file out of the next version" : "Include this file in the next version"}
            aria-label={`${isStaged ? "Remove from the next version" : "Include in the next version"}: ${c.path}`}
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
        <span>Saved versions · branch {git.branch}</span>
        <button onClick={() => void refresh()} title="Check again for changes" aria-label="Check again for changes">
          ↻
        </button>
      </header>
      <div className="panel-form">
        <textarea rows={3} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="A short note about what you changed" />
        <button
          className="primary"
          disabled={busy || !message.trim() || staged.length === 0}
          title={staged.length === 0 ? "First click + next to the files you want to include" : ""}
          onClick={() =>
            void run(async () => {
              const hash = await api.gitCommit(workspace.id, message);
              setMessage("");
              say(`Saved a new version (${hash})`);
            })
          }
        >
          Save a version with {staged.length} file{staged.length === 1 ? "" : "s"}
        </button>
      </div>
      <div className="panel-body">
        {help}
        {list("Ready to save", "Nothing yet. Click + next to a changed file.", staged, true)}
        {list("Changed files", "No files have changed since the last saved version.", unstaged, false)}
        <h4>History of saved versions</h4>
        {log.length === 0 && <p className="hint pad">No version has been saved yet.</p>}
        {log.map((c) => (
          <div className="commit" key={c.hash} title={`${c.author}, ${new Date(c.at * 1000).toLocaleString()}`}>
            <code>{c.hash}</code> {c.subject}
          </div>
        ))}
      </div>
    </>
  );
}
