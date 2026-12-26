import type { AgentSpec } from "../ipc";

/** How each CLI takes its first prompt; "Another program" is typed into once it is ready. */
export const PRESETS: { label: string; spec: AgentSpec }[] = [
  { label: "Claude Code", spec: { command: "claude", prompt_flag: "", ready_text: "" } },
  { label: "Codex", spec: { command: "codex", prompt_flag: "", ready_text: "" } },
  { label: "OpenCode", spec: { command: "opencode", prompt_flag: "--prompt", ready_text: "" } },
  { label: "Another program", spec: { command: "", prompt_flag: null, ready_text: "" } },
];
