import { FilePlus, FolderOpen, FolderPlus, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import HowTo from "../components/HowTo";
import { NeedFolder } from "../components/EmptyState";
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
  const { openFile, workspace, ask, fail, refresh, close, tabs, active, rename } = useStore();

  async function renameEntry() {
    const name = await ask(`New name for "${entry.path}". Type the name only, including its ending, like notes.txt. It stays in the same folder.`, { input: true, confirmLabel: "Rename" });
    if (name?.trim() && name.trim() !== entry.name) await rename(entry.path, name.trim());
  }

  async function remove() {
    const ok = await ask(`Move "${entry.path}" to the Recycle Bin? You can get it back from the Recycle Bin on your desktop.`, { confirmLabel: "Move to Recycle Bin" });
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
        <button className="row-action" title="Rename" aria-label={`Rename ${entry.name}`} onClick={() => void renameEntry()}>
          ✎
        </button>
        <button className="row-action" title="Move to the Recycle Bin" aria-label={`Delete ${entry.name}`} onClick={() => void remove()}>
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
        <header className="panel-header"><span>Files</span></header>
        <div className="panel-body">
          <HowTo
            id="files"
            what="Your project's files, shown as a list of folders. Click a file to open it in the editor."
            steps={["Click “Open a project folder” and pick the folder where your project lives.", "Click a folder to open it, then click a file to edit it.", "Press Ctrl+S to save your changes."]}
          />
          <NeedFolder what="There are no files to show yet." pad />
        </div>
      </>
    );

  async function create(kind: "file" | "folder") {
    const name = await ask(
      kind === "file" ? "Name of the new file. To put it in a folder, write the folder first, like docs/notes.txt." : "Name of the new folder. To put it inside another folder, write that first, like docs/images.",
      { input: true, confirmLabel: kind === "file" ? "Create file" : "Create folder" },
    );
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
          <button className="icon" onClick={() => void create("file")} title="New file" aria-label="New file">
            <FilePlus size={16} strokeWidth={1.6} />
          </button>
          <button className="icon" onClick={() => void create("folder")} title="New folder" aria-label="New folder">
            <FolderPlus size={16} strokeWidth={1.6} />
          </button>
          <button className="icon" onClick={() => void refresh()} title="Look for new files" aria-label="Look for new files">
            <RotateCw size={15} strokeWidth={1.6} />
          </button>
          <button className="icon" onClick={() => void openFolder()} title="Open a different folder" aria-label="Open a different folder">
            <FolderOpen size={16} strokeWidth={1.6} />
          </button>
        </span>
        <HowTo
          id="files"
          what="Your project's files, shown as a list of folders. Click a file to open it in the editor."
          steps={["Click a folder to open it, then click a file to edit it.", "Press Ctrl+S to save your changes. A dot next to the file name means it has unsaved changes.", "The buttons at the top add a file or a folder. Point at a name to rename it or move it to the Recycle Bin."]}
        />
      </header>
      <div className="panel-body">
        <Folder key={workspace.id} path="" depth={0} />
      </div>
    </>
  );
}
