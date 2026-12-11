// Typed wrappers for the Phase 3 (developer operations) commands in src-tauri/src/devops.rs.
import { invoke } from "@tauri-apps/api/core";
import type { AuditEvent, Commit } from "../ipc";

export type Column = "todo" | "doing" | "verifying" | "review" | "done";
export type Card = {
  id: number;
  title: string;
  detail: string;
  /** "user", an agent name, or "" for any agent. */
  assignee: string;
  status: Column;
  priority: 1 | 2 | 3;
  paths: string[];
  depends_on: number[];
  blocked_by: number[];
  summary: string;
  note: string;
  created_at: number;
  updated_at: number;
  moves: Column[];
  editable: boolean;
  reviewable: boolean;
};
export type NewCard = {
  title: string;
  detail: string;
  assignee: string;
  priority: number;
  paths: string[];
  depends_on: number[];
};
export type CardEdit = { title: string; detail: string; assignee: string; priority: number };
export type Metrics = {
  counts: [Column, number][];
  done_last_7_days: number;
  median_cycle_ms: number | null;
  cycle_samples: number;
};
export type Board = {
  cards: Card[];
  metrics: Metrics;
  activity: AuditEvent[];
  commits: Commit[];
  verify_command: string;
};

export type Day = { day: string; count: number };
export type Named = { name: string; count: number };
export type Dashboard = {
  root: string;
  branch: string;
  git: {
    is_repo: boolean;
    total_commits: number;
    days: Day[];
    commits_last_year: number;
    current_streak: number;
    longest_streak: number;
    authors: Named[];
    last_commit: { hash: string; subject: string; author: string; at: number } | null;
    history_capped: boolean;
  };
  code: {
    files: number;
    lines: number;
    by_ext: { ext: string; files: number; lines: number }[];
    binary_skipped: number;
    large_skipped: number;
    capped: boolean;
  };
  tasks: Named[];
  agent_days: Day[];
  agent_actions: Named[];
  agent_total: number;
  models: {
    calls: number;
    errors: number;
    input_tokens: number;
    output_tokens: number;
    cost_estimate: number | null;
    priced_calls: number;
    by_model: Named[];
  };
  deployments: Named[];
  tests: { runs: number; passed: number; pass_rate: number | null };
};

export type TestRun = {
  id: number;
  at: number;
  trigger: "manual" | "commit";
  command: string;
  head: string;
  exit_code: number | null;
  passed: boolean;
  duration_ms: number;
  output: string;
};
export type TestsState = {
  verify_command: string;
  auto: boolean;
  is_repo: boolean;
  running: { started_at: number; trigger: string } | null;
  history: TestRun[];
};
export type ReviewScope = "staged" | "working" | "last_commit";
export type ReviewFinding = {
  severity: "high" | "medium" | "low";
  file: string;
  line: number | null;
  title: string;
  detail: string;
  suggestion: string;
};
export type Review = {
  id: number;
  at: number;
  scope: ReviewScope;
  head: string;
  model: string;
  summary: string;
  findings: ReviewFinding[];
};

export type VercelAccount = { username: string; name: string | null; email: string | null };
export type VercelProject = {
  id: string;
  name: string;
  framework: string | null;
  updated_at: number;
  production_urls: string[];
};
export type LinkedProject = { id: string; name: string };
export type VercelState = { connected: boolean; team: string; linked: LinkedProject | null };
export type Deployment = {
  id: string;
  url: string | null;
  state: string;
  target: string | null;
  created_at: number;
  project_id: string;
  project_name: string;
  aliases: string[];
};
export type LogLine = { at: number; kind: string; text: string };

export type PostStatus = "draft" | "approved" | "publishing" | "published" | "failed" | "rejected";
export type Post = {
  id: number;
  created_at: number;
  commits: string[];
  channel: string;
  body: string;
  status: PostStatus;
  scheduled_at: number | null;
  published_at: number | null;
  external_id: string | null;
  external_url: string | null;
  error: string;
  model: string;
};
export type Candidate = {
  hash: string;
  short: string;
  subject: string;
  author: string;
  at: number;
  relevant: boolean;
  reason: string;
};
export type ShiplogState = { posts: Post[]; candidates: Candidate[]; linkedin_connected: boolean; is_repo: boolean };

export const devopsApi = {
  board: (workspaceId: string) => invoke<Board>("board_state", { workspaceId }),
  createCard: (workspaceId: string, card: NewCard) => invoke<number>("board_create", { workspaceId, card }),
  editCard: (workspaceId: string, id: number, change: CardEdit) => invoke<void>("board_edit", { workspaceId, id, change }),
  moveCard: (workspaceId: string, id: number, to: Column) => invoke<void>("board_move", { workspaceId, id, to }),

  dashboard: (workspaceId: string) =>
    invoke<Dashboard>("dashboard_state", { workspaceId, tzMinutes: -new Date().getTimezoneOffset() }),

  tests: (workspaceId: string) => invoke<TestsState>("tests_state", { workspaceId }),
  runTests: (workspaceId: string) => invoke<void>("tests_run", { workspaceId }),
  stopTests: (workspaceId: string) => invoke<void>("tests_stop", { workspaceId }),
  setTestCommand: (workspaceId: string, command: string) => invoke<void>("tests_set_command", { workspaceId, command }),
  setAutoTests: (workspaceId: string, on: boolean) => invoke<void>("tests_set_auto", { workspaceId, on }),
  runReview: (workspaceId: string, scope: ReviewScope, requestId: string) =>
    invoke<Review>("review_run", { workspaceId, scope, requestId }),
  cancelRequest: (requestId: string) => invoke<void>("request_cancel", { requestId }),
  reviews: (workspaceId: string) => invoke<Review[]>("review_list", { workspaceId }),
  findingToTask: (workspaceId: string, reviewId: number, index: number) =>
    invoke<number>("review_to_task", { workspaceId, reviewId, index }),

  vercel: (workspaceId: string) => invoke<VercelState>("vercel_state", { workspaceId }),
  vercelConnect: (token: string, team: string) => invoke<VercelAccount>("vercel_connect", { token, team }),
  vercelDisconnect: () => invoke<void>("vercel_disconnect"),
  vercelSetTeam: (team: string) => invoke<void>("vercel_set_team", { team }),
  vercelOverview: () => invoke<{ account: VercelAccount; projects: VercelProject[] }>("vercel_overview"),
  vercelLink: (workspaceId: string, project: LinkedProject) => invoke<void>("vercel_link", { workspaceId, project }),
  vercelDeployments: (workspaceId: string, projectId: string) =>
    invoke<Deployment[]>("vercel_deployments", { workspaceId, projectId }),
  vercelDeployment: (id: string) => invoke<Deployment>("vercel_deployment", { id }),
  vercelLogs: (id: string) => invoke<LogLine[]>("vercel_logs", { id }),
  vercelRedeploy: (workspaceId: string, id: string, projectName: string, production: boolean) =>
    invoke<Deployment>("vercel_redeploy", { workspaceId, id, projectName, production }),
  vercelCache: (projectId: string | null) => invoke<Deployment[]>("vercel_cache", { projectId }),

  shiplog: (workspaceId: string) => invoke<ShiplogState>("shiplog_state", { workspaceId }),
  generatePost: (workspaceId: string, hashes: string[], requestId: string) =>
    invoke<Post>("shiplog_generate", { workspaceId, hashes, requestId }),
  editPost: (workspaceId: string, id: number, body: string) => invoke<void>("shiplog_edit", { workspaceId, id, body }),
  approvePost: (workspaceId: string, id: number) => invoke<void>("shiplog_approve", { workspaceId, id }),
  rejectPost: (workspaceId: string, id: number) => invoke<void>("shiplog_reject", { workspaceId, id }),
  schedulePost: (workspaceId: string, id: number, at: number | null) =>
    invoke<void>("shiplog_schedule", { workspaceId, id, at }),
  deletePost: (workspaceId: string, id: number) => invoke<void>("shiplog_delete", { workspaceId, id }),
  markPosted: (workspaceId: string, id: number, url: string) =>
    invoke<void>("shiplog_mark_posted", { workspaceId, id, url }),
  publishPost: (workspaceId: string, id: number) => invoke<Post>("shiplog_publish", { workspaceId, id }),
  linkedinConnect: (token: string) => invoke<string>("linkedin_connect", { token }),
  linkedinDisconnect: () => invoke<void>("linkedin_disconnect"),
};
