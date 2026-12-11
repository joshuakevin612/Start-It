import { create } from "zustand";

// A tiny way for any page to switch the main view (App.tsx listens).
export const GOTO_EVENT = "startit:goto";

export function goTo(view: string) {
  window.dispatchEvent(new CustomEvent(GOTO_EVENT, { detail: view }));
}

/** "I write code": shows the coding tools. Off unless the owner turns it on in Settings. */
export const useCodeMode = create<{ on: boolean; set: (on: boolean) => void }>((set) => ({
  on: localStorage.getItem("startit.codeMode") === "1",
  set: (on) => {
    localStorage.setItem("startit.codeMode", on ? "1" : "0");
    set({ on });
  },
}));
