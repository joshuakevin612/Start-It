import { Check, ChevronsUpDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { launchpadApi } from "../../ipc/launchpad";
import { useCodeMode } from "../../nav";
import { useStore } from "../../store";
import { useLaunchpad, useSelected } from "./state";

/** Which idea you are working on, and everything you can do to the idea itself. Lives at the top of the menu. */
export default function IdeaMenu() {
  const { ventures, selectedId, select, load } = useLaunchpad();
  const { ask, fail, say, workspace } = useStore();
  const venture = useSelected();
  const codeMode = useCodeMode((c) => c.on);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => (document.removeEventListener("pointerdown", away), document.removeEventListener("keydown", key));
  }, [open]);

  async function create() {
    setOpen(false);
    const name = await ask("What is it called? A working name is fine.", { input: true, confirmLabel: "Save idea" });
    if (!name?.trim()) return;
    try {
      const v = await launchpadApi.createVenture(name, null);
      await load();
      select(v.id);
    } catch (e) {
      fail(e);
    }
  }
  async function rename() {
    if (!venture) return;
    setOpen(false);
    const name = await ask(`New name for "${venture.name}"`, { input: true, confirmLabel: "Rename idea" });
    if (name?.trim()) await launchpadApi.renameVenture(venture.id, name).then(load, fail);
  }
  async function link() {
    if (!venture) return;
    setOpen(false);
    const next = venture.workspace_id ? null : (workspace?.id ?? null);
    await launchpadApi.linkWorkspace(venture.id, next).then(() => {
      say(next ? "Connected to the open project folder" : "Disconnected from the project folder");
      return load();
    }, fail);
  }
  async function remove() {
    if (!venture) return;
    setOpen(false);
    const ok = await ask(
      `Delete "${venture.name}" and everything built for it: the write-up, reviews, advice, website and people? This cannot be undone. A website already published stays online until you remove it on Vercel.`,
      { confirmLabel: "Delete this idea and everything in it" },
    );
    if (ok === null) return;
    await launchpadApi.deleteVenture(venture.id).then(async () => {
      await load();
      say("Idea deleted");
    }, fail);
  }

  return (
    <div className="idea-menu lp-picker" ref={box}>
      <button className="idea-now" aria-expanded={open} title="Switch or manage ideas" onClick={() => setOpen((o) => !o)}>
        <span>{venture?.name ?? "No idea yet"}</span>
        <ChevronsUpDown size={15} strokeWidth={1.6} aria-hidden="true" />
      </button>
      {open && (
        <div className="menu" role="group" aria-label="Ideas">
          {ventures.length > 0 && (
            <div className="menu-list">
              {ventures.map((v) => (
                <button key={v.id} aria-current={v.id === selectedId} onClick={() => (select(v.id), setOpen(false))}>
                  <span>{v.name}</span>
                  {v.id === selectedId && <Check size={15} strokeWidth={1.8} aria-hidden="true" />}
                </button>
              ))}
            </div>
          )}
          <button onClick={() => void create()}>New idea</button>
          {venture && <button onClick={() => void rename()}>Rename</button>}
          {venture && codeMode && (venture.workspace_id || workspace) && (
            <button onClick={() => void link()}>{venture.workspace_id ? "Disconnect project folder" : "Connect open project folder"}</button>
          )}
          {venture && (
            <button className="danger" onClick={() => void remove()}>
              Delete idea
            </button>
          )}
        </div>
      )}
    </div>
  );
}
