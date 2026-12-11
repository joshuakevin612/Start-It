// A tiny way for any page to switch the main view (App.tsx listens).
export const GOTO_EVENT = "startit:goto";

export function goTo(view: string) {
  window.dispatchEvent(new CustomEvent(GOTO_EVENT, { detail: view }));
}
