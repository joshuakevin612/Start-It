import { create } from "zustand";

// A tiny way for any page to switch the main view (App.tsx listens).
export const GOTO_EVENT = "startit:goto";

export type Goto = string | { view: string; instant: boolean };

/** `instant` skips the page animation: used when the move comes from the keyboard. */
export function goTo(view: string, instant = false) {
  window.dispatchEvent(new CustomEvent<Goto>(GOTO_EVENT, { detail: instant ? { view, instant } : view }));
}

/** "I write code": shows the coding tools. Off unless the owner turns it on in Settings. */
export const useCodeMode = create<{ on: boolean; set: (on: boolean) => void }>((set) => ({
  on: localStorage.getItem("startit.codeMode") === "1",
  set: (on) => {
    localStorage.setItem("startit.codeMode", on ? "1" : "0");
    set({ on });
  },
}));
