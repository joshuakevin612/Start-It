import { useEffect, useState } from "react";
import { api, type Entry } from "../ipc";
import { baseName } from "../lib/text";
import { useStore } from "../store";

function Folder({ path, depth }: { path: string; depth: number }) {
  const { workspace, treeVersion, fail } = useStore();
  const [entries, setEntries] = useState<Entry[]>([]);
  useEffect(() => {
    if (!workspace) return;
    let live = true;
    api.list(workspace.id, path).then((e) => live && setEntries(e), fail);
    return () => {
      live = false;
    };
  }, [workspace, path, treeVersion, fail]);
  return (
    <>
      {entries.map((e) => (
        <Node key={e.path} entry={e} depth={depth} />
      ))}
    </>
  );
}

function Node({ entry, depth }: { entry: Entry; depth: number }) {
  const [open, setOpen] = useState(false);
  const { openFile, workspace, ask, fail, refresh, close, tabs, active } = useStore();

  async function remove() {
    const ok = await ask(`Move ${entry.path} to the Recycle Bin?`, { confirmLabel: "Move to Recycle Bin" });
    if (ok === null || !workspace) return;
    try {
      await api.remove(workspace.id, entry.path);
      for (const t of tabs) {
        if (t.path === entry.path || t.path.startsWith(`${entry.path}/`)) await close(t.key);
      }
      await refresh();
    } catch (e) {
      fail(e);
    }
  }

  return (
    <>
      <div className={`row${active === `file:${entry.path}` ? " selected" : ""}`} style={{ paddingLeft: 8 + depth * 12 }}>
        <button
          className="row-main"
          onClick={() => (entry.is_dir ? setOpen(!open) : void openFile(entry.path))}
          aria-expanded={entry.is_dir ? open : undefined}
        >
          <span className="twisty">{entry.is_dir ? (open ? "▾" : "▸") : ""}</span>
          {entry.name}
        </button>
        <button className="row-action" title="Delete" aria-label={`Delete ${entry.name}`} onClick={() => void remove()}>
          ×
        </button>
      </div>
      {entry.is_dir && open && <Folder path={entry.path} depth={depth + 1} />}
    </>
  );
}

export default function Explorer() {
  const { workspace, ask, fail, refresh, openFile, openFolder } = useStore();
  if (!workspace)
    return (
      <>
        <header className="panel-header">Explorer</header>
        <div className="panel-body pad">
          <button className="primary" onClick={() => void openFolder()}>
            Open a folder
          </button>
        </div>
      </>
    );

  async function create(kind: "file" | "folder") {
    const name = await ask(`New ${kind} (path inside the folder)`, { input: true, confirmLabel: "Create" });
    if (!name?.trim() || !workspace) return;
    const path = name.trim().replace(/\\/g, "/");
    try {
      if (kind === "folder") await api.createDir(workspace.id, path);
      else await api.write(workspace.id, path, "", null);
      await refresh();
      if (kind === "file") await openFile(path);
    } catch (e) {
      fail(e);
    }
  }

  return (
    <>
      <header className="panel-header">
        <span title={workspace.root}>{baseName(workspace.root)}</span>
        <span className="actions">
          <button onClick={() => void create("file")}>+ File</button>
          <button onClick={() => void create("folder")}>+ Folder</button>
          <button onClick={() => void refresh()} title="Refresh" aria-label="Refresh">
            ↻
          </button>
          <button onClick={() => void openFolder()}>Open…</button>
        </span>
      </header>
      <div className="panel-body">
        <Folder key={workspace.id} path="" depth={0} />
      </div>
    </>
  );
}
