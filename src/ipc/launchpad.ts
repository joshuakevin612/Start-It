// Typed wrappers for the Launchpad (Phase 4) commands. All model calls, fetches and key access happen in Rust.
import { Channel, invoke } from "@tauri-apps/api/core";
import type { ChatEvent } from "../ipc";

export type Venture = { id: string; name: string; workspace_id: string | null; created_at: number; updated_at: number };

export const BRIEF_FIELDS = [
  "name",
  "one_liner",
  "problem",
  "target_customer",
  "market",
  "solution",
  "differentiation",
  "revenue_model",
  "pricing",
  "competitors",
  "feasibility",
  "risks",
  "goals",
] as const;
export type BriefField = (typeof BRIEF_FIELDS)[number];
export type Brief = Record<BriefField, string> & { open_questions: string[] };
export type BriefVersion = { version: number; at: number; reason: string; brief: Brief };
export type FieldChange = { field: string; from: string; to: string };
export type StaleItem = { kind: "war_room" | "landing"; built_on: number; current: number; changed: string[] };
export type TopicStatus = { topic: string; covered: boolean; missing: string[] };
export type BriefState = { latest: BriefVersion | null; topics: TopicStatus[]; stale: StaleItem[] };
export type SavedBrief = { version: BriefVersion; changed: boolean };
export type SparkTurn = {
  id: number;
  at: number;
  topic: string;
  question: string;
  suggestion: string;
  answer: string | null;
  decision: "pending" | "accepted" | "modified" | "rejected";
  model: string;
};
export type SparkAnswered = { turn: SparkTurn; brief: BriefVersion | null };

export type PersonaReport = {
  score: number;
  verdict: string;
  strengths: string[];
  weaknesses: string[];
  risks: string[];
  blind_spots: string[];
  recommendations: string[];
  pivots: string[];
};
export type Synthesis = {
  summary: string;
  critical_blind_spots: string[];
  top_risks: string[];
  pivot_recommendations: string[];
  next_actions: string[];
};
export type WarReport = {
  id: number;
  venture_id: string;
  at: number;
  brief_version: number;
  skeptic: PersonaReport;
  champion: PersonaReport;
  operator: PersonaReport;
  synthesis: Synthesis;
  liftoff_score: number;
  models: { skeptic: string; champion: string; operator: string; synthesis: string };
};
export type WarProgress =
  | { type: "started"; brief_version: number }
  | { type: "persona"; persona: string; score: number; model: string }
  | { type: "synthesizing" };

export type CofounderMessage = { role: "user" | "assistant"; content: string; model: string | null; at: number };

export type Counted = { value: string; count: number };
export type Tokens = {
  colors: Counted[];
  roles: { background: string | null; text: string | null; accent: string | null; note: string };
  custom_properties: { name: string; value: string }[];
  fonts: Counted[];
  google_fonts: string[];
  font_sizes: Counted[];
  spacing: Counted[];
  radii: Counted[];
  shadows: Counted[];
};
export type MoodSource = {
  url: string;
  final_url: string;
  title: string;
  headings: string[];
  stylesheets_fetched: number;
  stylesheets_failed: string[];
};
export type DesignProfile = {
  id: number;
  name: string;
  sources: MoodSource[];
  tokens: Tokens;
  notes: string;
  created_at: number;
  updated_at: number;
};
export type Analysis = { profile: DesignProfile; warnings: string[] };

export type LandingContent = {
  title: string;
  meta_description: string;
  hero: { headline: string; subheadline: string; cta_label: string };
  problem: string;
  features: { title: string; body: string }[];
  how_it_works: string[];
  faq: { q: string; a: string }[];
  final_cta: { headline: string; cta_label: string };
  form: { heading: string; button_label: string; collect_name: boolean; collect_message: boolean };
};
export type LandingPage = {
  id: number;
  venture_id: string;
  brief_version: number;
  design_profile_id: number | null;
  slug: string;
  content: LandingContent;
  created_at: number;
  updated_at: number;
  vercel_project: string | null;
  live_url: string | null;
  deployed_at: number | null;
};
export type LandingRevision = { id: number; at: number; instruction: string; content: LandingContent };
export type SiteFile = { path: string; bytes: number };
export type DeployResult = { page: LandingPage; state: string; url: string | null };
export type SyncReport = { listed: number; imported: number; duplicates: number; skipped: string[]; deleted: number };
export type Lead = {
  id: number;
  venture_id: string;
  source: string;
  email: string;
  name: string;
  message: string;
  captured_at: number;
  external_id: string | null;
};

export const launchpadApi = {
  cancel: (requestId: string) => invoke<void>("launchpad_cancel", { requestId }),

  ventures: () => invoke<Venture[]>("venture_list"),
  createVenture: (name: string, workspaceId: string | null) => invoke<Venture>("venture_create", { name, workspaceId }),
  renameVenture: (id: string, name: string) => invoke<void>("venture_rename", { id, name }),
  linkWorkspace: (id: string, workspaceId: string | null) => invoke<void>("venture_link_workspace", { id, workspaceId }),
  deleteVenture: (id: string) => invoke<void>("venture_delete", { id }),

  brief: (ventureId: string) => invoke<BriefState>("brief_get", { ventureId }),
  briefHistory: (ventureId: string) => invoke<BriefVersion[]>("brief_history", { ventureId }),
  briefDiff: (ventureId: string, from: number, to: number) => invoke<FieldChange[]>("brief_diff", { ventureId, from, to }),
  saveBrief: (ventureId: string, brief: Brief) => invoke<SavedBrief>("brief_save", { ventureId, brief }),

  sparkStart: (ventureId: string, requestId: string, idea: string) =>
    invoke<BriefVersion>("spark_start", { ventureId, requestId, idea }),
  sparkTurns: (ventureId: string) => invoke<SparkTurn[]>("spark_turns", { ventureId }),
  sparkNext: (ventureId: string, requestId: string) => invoke<SparkTurn | null>("spark_next", { ventureId, requestId }),
  sparkAnswer: (turnId: number, decision: "accept" | "modify" | "reject", text: string | null, requestId: string) =>
    invoke<SparkAnswered>("spark_answer", { turnId, decision, text, requestId }),

  warRoomRun: (ventureId: string, requestId: string, onEvent: (e: WarProgress) => void) => {
    const channel = new Channel<WarProgress>();
    channel.onmessage = onEvent;
    return invoke<WarReport>("war_room_run", { ventureId, requestId, onEvent: channel });
  },
  warRoomReports: (ventureId: string) => invoke<WarReport[]>("war_room_reports", { ventureId }),

  cofounderHistory: (ventureId: string) => invoke<CofounderMessage[]>("cofounder_history", { ventureId }),
  cofounderClear: (ventureId: string) => invoke<void>("cofounder_clear", { ventureId }),
  cofounderSend: (ventureId: string, requestId: string, text: string, onEvent: (e: ChatEvent) => void) => {
    const channel = new Channel<ChatEvent>();
    channel.onmessage = onEvent;
    return invoke<void>("cofounder_send", { ventureId, requestId, text, onEvent: channel });
  },

  analyzeSites: (name: string, urls: string[], requestId: string) =>
    invoke<Analysis>("moodboard_analyze", { name, urls, requestId }),
  profiles: () => invoke<DesignProfile[]>("moodboard_profiles"),
  renameProfile: (id: number, name: string) => invoke<void>("moodboard_rename", { id, name }),
  deleteProfile: (id: number) => invoke<void>("moodboard_delete", { id }),
  refineProfile: (id: number, instruction: string, requestId: string) =>
    invoke<DesignProfile>("moodboard_refine", { id, instruction, requestId }),

  landing: (ventureId: string) => invoke<LandingPage | null>("landing_get", { ventureId }),
  generateLanding: (ventureId: string, profileId: number | null, requestId: string) =>
    invoke<LandingPage>("landing_generate", { ventureId, profileId, requestId }),
  editLanding: (pageId: number, instruction: string, requestId: string) =>
    invoke<LandingPage>("landing_edit_ai", { pageId, instruction, requestId }),
  saveLanding: (pageId: number, content: LandingContent) => invoke<LandingPage>("landing_save", { pageId, content }),
  setLandingDesign: (pageId: number, profileId: number | null) =>
    invoke<LandingPage>("landing_set_design", { pageId, profileId }),
  landingRevisions: (pageId: number) => invoke<LandingRevision[]>("landing_revisions", { pageId }),
  restoreLanding: (pageId: number, revisionId: number) => invoke<LandingPage>("landing_restore", { pageId, revisionId }),
  landingPreview: (pageId: number) => invoke<string>("landing_preview", { pageId }),
  landingFiles: (pageId: number) => invoke<SiteFile[]>("landing_files", { pageId }),

  leads: (ventureId: string) => invoke<Lead[]>("leads_list", { ventureId }),
  exportLeads: (ventureId: string) => invoke<string | null>("leads_export_csv", { ventureId }),
  syncLeads: (ventureId: string, deleteAfter: boolean) => invoke<SyncReport>("leads_sync", { ventureId, deleteAfter }),
  blobTokenState: (ventureId: string) => invoke<boolean>("blob_token_state", { ventureId }),
  blobTokenSave: (ventureId: string, token: string) => invoke<void>("blob_token_save", { ventureId, token }),
  blobTokenDelete: (ventureId: string) => invoke<void>("blob_token_delete", { ventureId }),
  deployLanding: (ventureId: string, requestId: string) => invoke<DeployResult>("landing_deploy", { ventureId, requestId }),
};
