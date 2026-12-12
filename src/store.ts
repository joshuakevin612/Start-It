import { create } from "zustand";
import { api, type GitStatus, type Workspace } from "./ipc";
import { matchEol } from "./lib/text";

export type FileTab = {
  kind: "file";
  key: string;
  path: string;
  content: string;
  saved: string;
  hash: string;
  line?: number;
};
export type DiffTab = {
  kind: "diff";
  key: string;
  path: string;
  original: string;
  modified: string;
  title: string;
  /** Present when this is an assistant proposal waiting for approval. */
  proposal?: { expected: string; workspaceId: string };
};
export type Tab = FileTab | DiffTab;

type Dialog = {
  message: string;
  input: boolean;
  confirmLabel: string;
  resolve: (value: string | null) => void;
};

export const isDirty = (t: Tab) => t.kind === "file" && t.content !== t.saved;

/** Tabs after `from` became `to`. Comparisons of the old name are closed. */
export function renameTabs(tabs: Tab[], active: string | null, from: string, to: string) {
  const moved = (p: string) => p === from || p.startsWith(`${from}/`);
  const next = tabs.flatMap((t): Tab[] => {
    if (!moved(t.path)) return [t];
    if (t.kind !== "file") return [];
    const path = to + t.path.slice(from.length);
    const key = `file:${path}`;
    if (t.key === active) active = key;
    return [{ ...t, path, key }];
  });
  if (!next.some((t) => t.key === active)) active = next.at(-1)?.key ?? null;
  return { tabs: next, active };
}

type State = {
  workspace: Workspace | null;
  tabs: Tab[];
  active: string | null;
  git: GitStatus | null;
  /** Why source control cannot be read, shown in the Git panel. */
  gitError: string | null;
  error: string | null;
  notice: string | null;
  dialog: Dialog | null;
  /** Bumped to make the file tree reload. */
  treeVersion: number;

  fail: (e: unknown) => void;
  say: (message: string) => void;
  ask: (message: string, options?: { input?: boolean; confirmLabel?: string }) => Promise<string | null>;
  openFolder: () => Promise<void>;
  setWorkspace: (w: Workspace) => void;
  openFile: (path: string, line?: number) => Promise<void>;
  openDiff: (path: string, staged: boolean) => Promise<void>;
  propose: (path: string, code: string) => Promise<void>;
  applyProposal: (key: string) => Promise<void>;
  edit: (key: string, content: string) => void;
  save: (key: string) => Promise<void>;
  close: (key: string) => Promise<void>;
  /** Renames on disk and moves open tabs along, keeping unsaved typing. */
  rename: (path: string, name: string) => Promise<void>;
  activate: (key: string) => void;
  refresh: () => Promise<void>;
};

export const useStore = create<State>((set, get) => {
  const upsert = (tab: Tab) =>
    set((s) => ({
      tabs: s.tabs.some((t) => t.key === tab.key)
        ? s.tabs.map((t) => (t.key === tab.key ? tab : t))
        : [...s.tabs, tab],
      active: tab.key,
    }));
  const patch = (key: string, change: Partial<FileTab>) =>
    set((s) => ({ tabs: s.tabs.map((t) => (t.key === key && t.kind === "file" ? { ...t, ...change } : t)) }));
  const drop = (key: string) =>
    set((s) => {
      const at = s.tabs.findIndex((t) => t.key === key);
      const tabs = s.tabs.filter((t) => t.key !== key);
      const active = s.active === key ? (tabs[Math.min(at, tabs.length - 1)]?.key ?? null) : s.active;
      return { tabs, active };
    });

  const saving = new Map<string, Promise<void>>();
  const write = async (key: string) => {
    const { workspace, tabs } = get();
    const tab = tabs.find((t) => t.key === key);
    if (!workspace || tab?.kind !== "file" || !isDirty(tab)) return;
    try {
      const hash = await api.write(workspace.id, tab.path, tab.content, tab.hash);
      patch(key, { saved: tab.content, hash });
      await get().refresh();
    } catch (e) {
      if (!String(e).includes("changed on disk")) return get().fail(e);
      const choice = await get().ask(`"${tab.path}" was changed by another program since you opened it. Replace that newer version with yours?`, {
        confirmLabel: "Replace with my version",
      });
      if (choice === null) return;
      try {
        // A file deleted on disk is recreated: nothing there to compare against.
          const current = await api.read(workspace.id, tab.path).then(
            (f) => f.hash,
            () => null,
          );
        const hash = await api.write(workspace.id, tab.path, tab.content, current);
        patch(key, { saved: tab.content, hash });
      } catch (again) {
        get().fail(again);
      }
    }
    };

  return {
    workspace: null,
    tabs: [],
    active: null,
    git: null,
    gitError: null,
    error: null,
    notice: null,
    dialog: null,
    treeVersion: 0,

    fail: (e) => set({ error: String(e) }),
    say: (message) => {
      set({ notice: message });
      setTimeout(() => get().notice === message && set({ notice: null }), 4000);
    },
    // window.confirm/prompt are unreliable inside Tauri, so dialogs are drawn by the app.
    ask: (message, options) =>
      new Promise((resolve) => {
        get().dialog?.resolve(null);
        set({
          dialog: {
            message,
            input: options?.input ?? false,
            confirmLabel: options?.confirmLabel ?? "OK",
            resolve: (value) => {
              set({ dialog: null });
              resolve(value);
            },
          },
        });
      }),

    openFolder: async () => {
      if (get().tabs.some(isDirty)) {
        const go = await get().ask("Some files have changes you have not saved. Open another folder and lose those changes?", { confirmLabel: "Lose changes and open" });
        if (go === null) return;
      }
      const picked = await api.pickWorkspace().catch((e) => (get().fail(e), null));
      if (picked) get().setWorkspace(picked);
    },
    setWorkspace: (workspace) => {
      set({ workspace, tabs: [], active: null, git: null, gitError: null, treeVersion: get().treeVersion + 1 });
      void get().refresh();
    },

    openFile: async (path, line) => {
      const { workspace, tabs } = get();
      if (!workspace) return;
      const key = `file:${path}`;
      if (tabs.some((t) => t.key === key)) {
        patch(key, { line });
        set({ active: key });
        return;
      }
      try {
        const file = await api.read(workspace.id, path);
        if (get().workspace?.id !== workspace.id) return;
        upsert({ kind: "file", key, path, content: file.content, saved: file.content, hash: file.hash, line });
      } catch (e) {
        get().fail(e);
      }
    },

    openDiff: async (path, staged) => {
      const { workspace } = get();
      if (!workspace) return;
      try {
        const diff = await api.gitDiff(workspace.id, path, staged);
        if (get().workspace?.id !== workspace.id) return;
        upsert({
          kind: "diff",
          key: `diff:${staged}:${path}`,
          path,
          title: `${path} (${staged ? "ready to save" : "changed"})`,
          ...diff,
        });
      } catch (e) {
        get().fail(e);
      }
    },

    propose: async (path, code) => {
      const { workspace, tabs } = get();
      if (!workspace) return;
      const open = tabs.find((t) => t.key === `file:${path}`);
      if (open && isDirty(open)) {
        get().fail("Save this file first, then ask the Assistant again. Its suggestion would otherwise replace your unsaved changes.");
        return;
      }
      try {
        const file = await api.read(workspace.id, path);
        if (get().workspace?.id !== workspace.id) return;
        upsert({
          kind: "diff",
          key: `proposal:${path}`,
          path,
          title: `${path} (suggested by the Assistant)`,
          original: file.content,
          modified: matchEol(code, file.content),
          proposal: { expected: file.hash, workspaceId: workspace.id },
        });
      } catch (e) {
        get().fail(e);
      }
    },

    applyProposal: async (key) => {
      const { workspace, tabs } = get();
      const tab = tabs.find((t) => t.key === key);
      if (!workspace || tab?.kind !== "diff" || tab.proposal?.workspaceId !== workspace.id) return;
      try {
        await api.applyEdit(workspace.id, tab.path, tab.modified, tab.proposal.expected);
        drop(key);
        await get().refresh();
        await get().openFile(tab.path);
        get().say(`Changed ${tab.path} as suggested`);
      } catch (e) {
        get().fail(e);
      }
    },

    edit: (key, content) => patch(key, { content }),

    // One save per file at a time: a second Ctrl+S waits, then finds nothing left to write.
    save: (key) => {
      const next = (saving.get(key) ?? Promise.resolve()).then(() => write(key));
      saving.set(key, next);
      return next;
    },

    close: async (key) => {
      const tab = get().tabs.find((t) => t.key === key);
      if (tab && isDirty(tab)) {
        const go = await get().ask(`"${tab.path}" has changes you have not saved. Close it and lose them?`, { confirmLabel: "Close without saving" });
        if (go === null) return;
      }
      drop(key);
    },

    rename: async (path, name) => {
      const { workspace } = get();
      if (!workspace) return;
      try {
        await Promise.all(saving.values()); // a save still running would recreate the old name
        const to = await api.rename(workspace.id, path, name);
        if (get().workspace?.id !== workspace.id) return;
        set((s) => renameTabs(s.tabs, s.active, path, to));
        await get().refresh();
      } catch (e) {
        get().fail(e);
      }
    },

    activate: (key) => set({ active: key }),

    /** Pick up changes made outside the editor (terminal, git, other tools). */
    refresh: async () => {
      const { workspace } = get();
      if (!workspace) return;
      let gitError: string | null = null;
      const git = await api.gitStatus(workspace.id).catch((e) => ((gitError = String(e)), null));
      if (get().workspace?.id !== workspace.id) return;
      set({ git, gitError, treeVersion: get().treeVersion + 1 });
      for (const tab of get().tabs) {
        if (tab.kind !== "file" || isDirty(tab)) continue;
        const file = await api.read(workspace.id, tab.path).catch(() => null);
        const now = get().tabs.find((t) => t.key === tab.key);
        if (file && now && !isDirty(now) && file.hash !== tab.hash) {
          patch(tab.key, { content: file.content, saved: file.content, hash: file.hash });
        }
      }
    },
  };
});
