// Typed wrappers for the Rust commands. All OS, network and key access happens there.
import { Channel, invoke } from "@tauri-apps/api/core";

export type Workspace = { id: string; root: string };
export type Entry = { name: string; path: string; is_dir: boolean };
export type FileContent = { content: string; hash: string };
export type Hit = { path: string; line: number; text: string };
export type Change = { path: string; index: string; worktree: string };
export type GitStatus = { is_repo: boolean; branch: string; changes: Change[] };
export type Commit = { hash: string; author: string; at: number; subject: string };
export type FileDiff = { original: string; modified: string };
export type Session = { id: string; title: string; cwd: string; owner: string; exit_code: number | null };
export type Kind = "anthropic" | "openai" | "gemini" | "openai_compatible";
export type Provider = {
  id: string;
  kind: Kind;
  label: string;
  base_url: string;
  model: string;
  priority: number;
  enabled: boolean;
  input_price: number | null;
  output_price: number | null;
};
export type ProviderView = Provider & { has_key: boolean; has_backup: boolean; checked_at: number | null };
export type StoredMessage = { role: "user" | "assistant"; content: string; model: string | null; context_path: string | null };
export type ChatEvent =
  | { type: "fallback"; from: string; reason: string }
  | { type: "start"; provider: string; model: string }
  | { type: "delta"; text: string }
  | { type: "done"; input_tokens: number | null; output_tokens: number | null; truncated: boolean };
export type AuditEvent = { id: number; at: number; actor: string; action: string; target: string; outcome: string };
export type AgentSpec = { command: string; prompt_flag: string | null; ready_text: string };
export type Bay = {
  id: string;
  name: string;
  role: "solo" | "lead" | "maker" | "critic";
  command: string;
  exit_code: number | null;
  waiting_prompt: boolean;
};
export type Task = {
  id: number;
  title: string;
  detail: string;
  assignee: string;
  status: "todo" | "doing" | "verifying" | "review" | "done";
  depends_on: number[];
  paths: string[];
  summary: string;
  note: string;
};
export type NewTask = Pick<Task, "title" | "detail" | "assignee" | "paths" | "depends_on">;
export type Claim = { id: number; path: string; owner: string; expires_at: number };
export type RelayMessage = { id: number; at: number; sender: string; recipient: string; body: string };
export type Approval = { id: number; at: number; requester: string; action: string; detail: string; status: string };
export type Schedule = {
  id: number;
  title: string;
  spec: AgentSpec;
  squad: boolean;
  prompt: string;
  next_run: number;
  every_minutes: number | null;
  enabled: boolean;
  last_run: number | null;
  last_result: string;
};
export type NewSchedule = Omit<Schedule, "id" | "last_run" | "last_result">;
export type Finding = { path: string; line: number; rule: string; preview: string };
export type AgentsState = {
  bays: Bay[];
  tasks: Task[];
  claims: Claim[];
  messages: RelayMessage[];
  approvals: Approval[];
  schedules: Schedule[];
  verify_command: string;
  hooks_installed: boolean;
};
export type ModelCall = {
  id: number;
  at: number;
  /** What it was for, in plain words; empty for requests made before this was recorded. */
  purpose: string;
  provider: string;
  model: string;
  latency_ms: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_estimate: number | null;
  error: string | null;
};

export const api = {
  pickWorkspace: () => invoke<Workspace | null>("workspace_pick"),
  lastWorkspace: () => invoke<Workspace | null>("workspace_last"),

  list: (workspaceId: string, path: string) => invoke<Entry[]>("fs_list", { workspaceId, path }),
  read: (workspaceId: string, path: string) => invoke<FileContent>("fs_read", { workspaceId, path }),
  write: (workspaceId: string, path: string, content: string, expected: string | null) =>
    invoke<string>("fs_write", { workspaceId, path, content, expected }),
  createDir: (workspaceId: string, path: string) => invoke<void>("fs_create_dir", { workspaceId, path }),
  rename: (workspaceId: string, path: string, name: string) => invoke<string>("fs_rename", { workspaceId, path, name }),
  remove: (workspaceId: string, path: string) => invoke<void>("fs_delete", { workspaceId, path }),
  search: (workspaceId: string, query: string) => invoke<Hit[]>("fs_search", { workspaceId, query }),

  gitStatus: (workspaceId: string) => invoke<GitStatus>("git_status", { workspaceId }),
  gitInit: (workspaceId: string) => invoke<void>("git_init", { workspaceId }),
  gitStage: (workspaceId: string, path: string) => invoke<void>("git_stage", { workspaceId, path }),
  gitUnstage: (workspaceId: string, path: string) => invoke<void>("git_unstage", { workspaceId, path }),
  gitCommit: (workspaceId: string, message: string) => invoke<string>("git_commit", { workspaceId, message }),
  gitLog: (workspaceId: string) => invoke<Commit[]>("git_log", { workspaceId }),
  gitDiff: (workspaceId: string, path: string, staged: boolean) =>
    invoke<FileDiff>("git_diff", { workspaceId, path, staged }),

  ptyOpen: (workspaceId: string, cols: number, rows: number) =>
    invoke<Session>("pty_open", { workspaceId, cols, rows }),
  ptyList: () => invoke<Session[]>("pty_list"),
  ptyAttach: (id: string, onBytes: (bytes: Uint8Array) => void) => {
    const channel = new Channel<ArrayBuffer | number[]>();
    channel.onmessage = (data) => onBytes(new Uint8Array(data));
    return invoke<void>("pty_attach", { id, onData: channel });
  },
  ptyWrite: (id: string, data: string) => invoke<void>("pty_write", { id, data }),
  ptyResize: (id: string, cols: number, rows: number) => invoke<void>("pty_resize", { id, cols, rows }),
  ptyClose: (id: string) => invoke<void>("pty_close", { id }),

  providers: () => invoke<ProviderView[]>("provider_list"),
  saveProvider: (provider: Provider, apiKey: string | null) => invoke<string>("provider_save", { provider, apiKey }),
  deleteProvider: (id: string) => invoke<void>("provider_delete", { id }),

  chatHistory: (workspaceId: string) => invoke<StoredMessage[]>("chat_history", { workspaceId }),
  chatClear: (workspaceId: string) => invoke<void>("chat_clear", { workspaceId }),
  chatSend: (
    workspaceId: string,
    requestId: string,
    text: string,
    context: { path: string; content: string } | null,
    onEvent: (e: ChatEvent) => void,
  ) => {
    const channel = new Channel<ChatEvent>();
    channel.onmessage = onEvent;
    return invoke<void>("chat_send", { workspaceId, requestId, text, context, onEvent: channel });
  },
  chatCancel: (requestId: string) => invoke<void>("chat_cancel", { requestId }),
  applyEdit: (workspaceId: string, path: string, content: string, expected: string | null) =>
    invoke<string>("assistant_apply_edit", { workspaceId, path, content, expected }),

  audit: () => invoke<AuditEvent[]>("audit_recent"),
  auditVerify: () => invoke<boolean>("audit_verify"),
  modelCalls: () => invoke<ModelCall[]>("model_calls"),
  closeToTray: () => invoke<boolean>("close_to_tray_get"),
  setCloseToTray: (on: boolean) => invoke<void>("close_to_tray_set", { on }),
  hideWindow: () => invoke<void>("window_hide"),
  quitApp: () => invoke<void>("app_quit"),
  emergencyStop: () => invoke<string>("emergency_stop"),

  agentsState: (workspaceId: string) => invoke<AgentsState>("agents_state", { workspaceId }),
  bayOpen: (workspaceId: string, name: string, spec: AgentSpec, prompt: string | null) =>
    invoke<Bay>("bay_open", { workspaceId, name, spec, prompt }),
  squadStart: (workspaceId: string, spec: AgentSpec, makers: number, goal: string) =>
    invoke<Bay[]>("squad_start", { workspaceId, spec, makers, goal }),
  taskAdd: (workspaceId: string, task: NewTask) => invoke<void>("task_add", { workspaceId, task }),
  taskDelete: (workspaceId: string, id: number) => invoke<void>("task_delete", { workspaceId, id }),
  taskReview: (workspaceId: string, id: number, approve: boolean, notes: string) =>
    invoke<void>("task_review", { workspaceId, id, approve, notes }),
  setVerifyCommand: (workspaceId: string, command: string) =>
    invoke<void>("verify_command_set", { workspaceId, command }),
  relayPost: (workspaceId: string, recipient: string, body: string) =>
    invoke<void>("relay_post", { workspaceId, recipient, body }),
  releaseClaims: (workspaceId: string, owner: string) => invoke<void>("claim_release", { workspaceId, owner }),
  decide: (id: number, approve: boolean) => invoke<void>("approval_decide", { id, approve }),
  scheduleAdd: (workspaceId: string, schedule: NewSchedule) => invoke<void>("schedule_add", { workspaceId, schedule }),
  scheduleDelete: (id: number) => invoke<void>("schedule_delete", { id }),
  scheduleEnable: (id: number, enabled: boolean) => invoke<void>("schedule_enable", { id, enabled }),
  installHooks: (workspaceId: string) => invoke<void>("hooks_install", { workspaceId }),
  scanStaged: (workspaceId: string) => invoke<Finding[]>("gatekeeper_scan", { workspaceId }),
};
