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
  stage: LeadStage;
  tags: string;
  follow_up: number | null;
};
export type LeadStage = "new" | "contacted" | "interested" | "customer" | "not_interested";
export type LeadEvent = { id: number; at: number; kind: "added" | "stage" | "note" | "draft" | "sent"; text: string };
export type LeadDraft = { reply_type: "interested" | "question" | "not_interested" | "none"; subject: string; body: string };

export type Testimonial = {
  id: number;
  name: string;
  role: string;
  quote: string;
  status: "pending" | "approved" | "rejected";
  source: "form" | "manual";
  created_at: number;
};

export type Icp = { who: string; size: string; pain: string; where_to_find: string; avoid: string };
export type Prospect = {
  id: number;
  venture_id: string;
  company: string;
  website: string;
  why_fit: string;
  source_url: string;
  evidence: string;
  source_check: "confirmed" | "partial" | "unconfirmed";
  contact_name: string;
  contact_role: string;
  name_on_page: boolean;
  email: string | null;
  email_page: string | null;
  status: "new" | "saved" | "dismissed";
  lead_id: number | null;
  found_at: number;
};

export type GrowthItem = {
  id: number;
  venture_id: string;
  kind: string;
  title: string;
  body: string;
  status: "draft" | "approved" | "rejected" | "done";
  source_url: string | null;
  source_check: "confirmed" | "partial" | "unconfirmed" | null;
  created_at: number;
};
export type Analytics = { moves: [string, number][];
  people: number;
  by_stage: [string, number][];
  per_week: [number, number][];
  from_page: number;
  added_by_hand: number;
  testimonials_approved: number;
  companies_found: number;
  companies_confirmed: number;
  drafts: number;
  done: number;
};

export const launchpadApi = {
  growthItems: (ventureId: string, prefix: string) => invoke<GrowthItem[]>("growth_list", { ventureId, prefix }),
  growthWrite: (ventureId: string, kind: string, note: string, requestId: string) => invoke<GrowthItem>("growth_generate", { ventureId, kind, note, requestId }),
  growthFind: (ventureId: string, kind: string, requestId: string) => invoke<GrowthItem[]>("growth_discover", { ventureId, kind, requestId }),
  growthStatus: (id: number, status: GrowthItem["status"]) => invoke<void>("growth_set_status", { id, status }),
  growthEdit: (id: number, title: string, body: string) => invoke<void>("growth_edit", { id, title, body }),
  growthDelete: (id: number) => invoke<void>("growth_delete", { id }),
  waiting: (ventureId: string) => invoke<{ text: string; view: string }[]>("growth_waiting", { ventureId }),
  agenda: (ventureId: string) => invoke<string[]>("growth_agenda", { ventureId }),
  analytics: (ventureId: string) => invoke<Analytics>("growth_analytics", { ventureId }),
  icp: (ventureId: string) => invoke<Icp | null>("prospector_icp", { ventureId }),
  saveIcp: (ventureId: string, icp: Icp) => invoke<Icp>("prospector_save_icp", { ventureId, icp }),
  draftIcp: (ventureId: string, requestId: string) => invoke<Icp>("prospector_draft_icp", { ventureId, requestId }),
  searchProspects: (ventureId: string, requestId: string) => invoke<Prospect[]>("prospector_search", { ventureId, requestId }),
  prospects: (ventureId: string) => invoke<Prospect[]>("prospector_list", { ventureId }),
  dismissProspect: (id: number) => invoke<void>("prospector_dismiss", { id }),
  restoreProspect: (id: number) => invoke<void>("prospector_restore", { id }),
  prospectToPeople: (id: number) => invoke<number>("prospector_add_to_people", { id }),
  testimonials: (ventureId: string) => invoke<Testimonial[]>("testimonials_list", { ventureId }),
  addTestimonial: (ventureId: string, name: string, role: string, quote: string, consent: boolean) =>
    invoke<void>("testimonials_add", { ventureId, name, role, quote, consent }),
  setTestimonialStatus: (id: number, status: Testimonial["status"]) => invoke<void>("testimonials_set_status", { id, status }),
  deleteTestimonial: (id: number) => invoke<void>("testimonials_delete", { id }),
  syncTestimonials: (ventureId: string) => invoke<SyncReport>("testimonials_sync", { ventureId }),
  addLead: (ventureId: string, email: string, name: string, note: string) => invoke<number>("crm_add", { ventureId, email, name, note }),
  setLeadStage: (leadId: number, stage: LeadStage) => invoke<void>("crm_set_stage", { leadId, stage }),
  setLeadTags: (leadId: number, tags: string) => invoke<void>("crm_set_tags", { leadId, tags }),
  setLeadFollowUp: (leadId: number, at: number | null) => invoke<void>("crm_set_follow_up", { leadId, at }),
  addLeadNote: (leadId: number, note: string) => invoke<void>("crm_add_note", { leadId, note }),
  leadEvents: (leadId: number) => invoke<LeadEvent[]>("crm_events", { leadId }),
  deleteLead: (leadId: number) => invoke<void>("crm_delete", { leadId }),
  draftLeadEmail: (leadId: number, reply: string, requestId: string) => invoke<LeadDraft>("crm_draft", { leadId, reply, requestId }),
  sendLeadEmail: (leadId: number, subject: string, body: string) => invoke<void>("crm_send", { leadId, subject, body }),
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
  deployLanding: (ventureId: string, requestId: string) => invoke<DeployResult>("landing_deploy", { ventureId, requestId }),
};
