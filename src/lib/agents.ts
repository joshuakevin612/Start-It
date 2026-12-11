import type { AgentSpec } from "../ipc";

/** How each CLI takes its first prompt; "Custom" is typed into once it is ready. */
export const PRESETS: { label: string; spec: AgentSpec }[] = [
  { label: "Claude Code", spec: { command: "claude", prompt_flag: "", ready_text: "" } },
  { label: "Codex", spec: { command: "codex", prompt_flag: "", ready_text: "" } },
  { label: "OpenCode", spec: { command: "opencode", prompt_flag: "--prompt", ready_text: "" } },
  { label: "Custom", spec: { command: "", prompt_flag: null, ready_text: "" } },
];

/** "a, b ,," → ["a","b"] */
export const parseList = (text: string) =>
  text
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

/** Task numbers such as "1, #3"; anything else is an error rather than silently dropped. */
export function parseTaskIds(text: string): number[] {
  return parseList(text).map((part) => {
    const id = Number(part.replace(/^#/, ""));
    if (!Number.isInteger(id) || id < 1) throw new Error(`"${part}" is not a task number`);
    return id;
  });
}

/** Plain names for task states. */
export const STATUS_LABEL: Record<string, string> = {
  todo: "To do",
  doing: "Doing",
  verifying: "Tests running",
  review: "Waiting for review",
  done: "Done",
};
