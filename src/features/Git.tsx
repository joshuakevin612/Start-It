import { RotateCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import HowTo from "../components/HowTo";
import { NeedFolder } from "../components/EmptyState";
import { plainError } from "../lib/errors";
import { api, type Change, type Commit } from "../ipc";
import { useStore } from "../store";
import { plainSubject } from "./devops/lib";

const CHANGE: Record<string, string> = { M: "Changed", A: "New", "?": "New", D: "Deleted", R: "Renamed", C: "Copied", U: "Clashes" };

const help = (
  <HowTo
    id="git"
    what="Saves your project at a moment you choose, like a checkpoint in a game. You can always see what changed and when."
    steps={[
      "Files you changed show up under “Changed files”. Click a name to see what is different.",
      "Press + next to every file you want to save.",
      "Write a short note about what you did, then press Save.",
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
        <header className="panel-header">Saved versions</header>
        <div className="panel-body">
          {help}
          {!workspace ? (
            <NeedFolder what="There is no project to keep versions of yet." pad />
          ) : (
            <div className="empty-state pad">
              <p>
                {gitError
                  ? `${plainError(gitError).message}`
                  : "This folder does not keep saved versions yet. Starting changes nothing in your files."}
              </p>
              {git && (
                <button className="primary" disabled={busy} onClick={() => void run(() => api.gitInit(workspace.id))}>
                  Start saving versions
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
        {title} {changes.length > 0 && changes.length}
      </h4>
      {changes.length === 0 && <p className="hint pad">{empty}</p>}
      {changes.map((c) => (
        <div className="row in-list" key={c.path}>
          <button className="row-main" title={`${c.path}. Click to see what changed.`} onClick={() => void openDiff(c.path, isStaged)}>
            {c.path}
            <span className="status">{CHANGE[isStaged ? c.index : c.worktree] ?? "Changed"}</span>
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
        <span>Saved versions</span>
        <span className="actions">
          <button className="icon" onClick={() => void refresh()} title="Check again for changes" aria-label="Check again for changes">
            <RotateCw size={15} strokeWidth={1.6} />
          </button>
        </span>
        {help}
      </header>
      <div className="panel-form">
        <textarea rows={3} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="A short note about what you changed" />
        <button
          className="primary"
          disabled={busy || !message.trim() || staged.length === 0}
          title={staged.length === 0 ? "First press + next to the files you want to include" : ""}
          onClick={() =>
            void run(async () => {
              await api.gitCommit(workspace.id, message);
              setMessage("");
              say("Version saved");
            })
          }
        >
          {staged.length === 0 ? "Save a version" : `Save a version with ${staged.length} file${staged.length === 1 ? "" : "s"}`}
        </button>
      </div>
      <div className="panel-body">
        {list("Going into the next version", "Press + next to a changed file.", staged, true)}
        {list("Changed files", "Nothing changed since the last saved version.", unstaged, false)}
        <h4>Earlier versions</h4>
        {log.length === 0 && <p className="hint pad">None yet.</p>}
        {log.map((c) => (
          <div className="commit" key={c.hash} title={`Saved ${new Date(c.at * 1000).toLocaleString()}`}>
            {plainSubject(c.subject)}
          </div>
        ))}
      </div>
    </>
  );
}
