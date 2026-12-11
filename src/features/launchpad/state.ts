// The venture picked in Launchpad is shared by every page.
import { create } from "zustand";
import { launchpadApi, type Venture } from "../../ipc/launchpad";

type State = {
  ventures: Venture[];
  loaded: boolean;
  selectedId: string | null;
  /** Bumped when something other than the page itself changes venture data (for example a rename). */
  version: number;
  load: () => Promise<void>;
  select: (id: string | null) => void;
  bump: () => void;
};

const KEY = "startit.launchpad.venture";

export const useLaunchpad = create<State>((set, get) => ({
  ventures: [],
  loaded: false,
  selectedId: localStorage.getItem(KEY),
  version: 0,
  load: async () => {
    const ventures = await launchpadApi.ventures();
    const current = get().selectedId;
    const selectedId = ventures.some((v) => v.id === current) ? current : (ventures[0]?.id ?? null);
    if (selectedId) localStorage.setItem(KEY, selectedId);
    else localStorage.removeItem(KEY);
    set({ ventures, loaded: true, selectedId });
  },
  select: (id) => {
    if (id) localStorage.setItem(KEY, id);
    set({ selectedId: id });
  },
  bump: () => set({ version: get().version + 1 }),
}));

export const useSelected = (): Venture | null =>
  useLaunchpad((s) => s.ventures.find((v) => v.id === s.selectedId) ?? null);
