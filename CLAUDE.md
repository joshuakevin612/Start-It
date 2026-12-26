# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**Full context:** read `PROJECT_CONTEXT.md` in this folder first, if present (local only, not in git). It has the complete feature spec, decisions, architecture, rules and phase plan. This file is the short version.

## Status

Phases 1–4 are built (Foundation, Agent IDE, Developer operations, Launchpad core). Open gaps and untested parts are listed in `PROJECT_CONTEXT.md` §0. Phase 5 is mostly built (CRM, Testimonials, Prospector, Signal drafts, Raise Room, analytics) with the basics of Nightshift (agenda, Event Radar, Comment Scout). Gmail sending is built but only tested against a local test server, not real Gmail. Not built: email open/click tracking, calendar, team roles, Phase 7. See `PROJECT_CONTEXT.md` §0.

## Commands

```powershell
npm install                              # dependencies
npm run tauri dev                        # run the app
npm run bundle                           # release build + NSIS installer (plain `tauri build` omits startit-cli)
cargo build -p startit-cli               # the CLI agents use; `tauri dev` builds it for you
npm run build                            # type-check and bundle the frontend
npm test                                 # frontend tests (Vitest)
cargo test --workspace                   # Rust tests
cargo test -p startit-core paths::       # one Rust module or test
npx vitest run -t "CRLF"                 # one frontend test
cargo clippy --workspace --all-targets   # lint
```

End-to-end test (drives the real app in a separate `dev.startit.e2e` profile): start it in one window, then run the script in another.

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"
npm run tauri -- dev --config tests/e2e/tauri.e2e.json
```

```powershell
node tests/e2e/smoke.mjs
```

```powershell
node tests/e2e/phase34.mjs
```

`phase34.mjs` covers Phases 3–4 with a local mock model and local test pages; it never calls Vercel, LinkedIn or Blob. `smoke.mjs` needs the window to have focus (the Git panel refreshes on focus).

## Architecture as built

- `crates/startit-core`: all logic, no Tauri types. `db` (SQLite and migrations; append new ones, never edit old), `audit` (append-only, hash-chained), `gate` (actor + action policy), `paths` (workspace jail), `fsops`, `git` (CLI wrapper), `pty` (backend owns sessions and scrollback), `secrets` (OS keychain), `gateway/` (providers, fallback, SSE).
- `src-tauri`: thin IPC layer in `commands.rs` (editor, git, terminals, model) and `agents.rs` (Bays, Squad, Relay, approvals, schedules, and the 500 ms background engine). Every change writes an audit record.
- `crates/startit-cli`: the program agents and git hooks run. Logic is in `startit-core::cli`; it opens the same SQLite file as the app.
- Phase 2 core modules: `bays`, `squad` (tasks and verification), `relay`, `claims`, `approvals`, `schedule`, `gatekeeper`, `hooks`.
- `crates/startit-devops` (Phase 3): `kanban`, `dashboard`, `testing`, `review`, `vercel` (REST client, also used by Launchpad), `shiplog`, `linkedin`. IPC in `src-tauri/src/devops.rs`.
- `crates/startit-launchpad` (Phase 4): `venture` (versioned founder brief + staleness), `spark`, `war_room`, `cofounder`, `moodboard`, `landing` + `render` (static site + `api/lead.js`), `blob`, `leads`, `crm`, `testimonials`, `prospector`, `growth` (Raise Room, Signal, Nightshift, analytics) (Phase 5-6). IPC in `src-tauri/src/launchpad.rs`.
- Each area registers its own Tauri state in `setup()` and its part of the emergency stop in `stop_all()`.
- `src`: React UI. The IPC layer (`ipc.ts`, `ipc/devops.ts`, `ipc/launchpad.ts`) is the only place that calls the backend; `store.ts` (zustand) holds editor state. Pages live in `src/features/devops` and `src/features/launchpad`; the rail switches between Forge and Launchpad.
- Model features use `gateway::complete` + `gateway::extract_json` and validate replies with serde before saving anything.

Rules to keep:
- The webview never receives an API key and never calls a provider.
- Resolve every workspace path with `paths::resolve` / `resolve_for_change`.
- Agents are `Actor::Agent` values; Claims are checked through `gate::check_claims`.
- Only the app decides approvals and sets the verify command. `startit-cli` must never gain a way to do either.
- Never type a prompt into a CLI that is asking a trust or login question.
- A provider failure falls back only if no reply text has arrived.
- Service tokens (Vercel `service:vercel`, LinkedIn `service:linkedin`, Blob `service:vercel-blob:<venture>`) live in the keychain only.
- Deploys and posts are external actions: the UI confirms first; only an approved Shiplog post can publish (enforced in Rust).
- Agent-assigned tasks reach done only through verification and review, never through the Board.

## What StartIt is

StartIt is a local-first desktop "Founder + Builder OS": one app that takes the owner from a business idea to a built, deployed, marketed product. It has two halves sharing one platform:

- **Launchpad**: startup creation, validation, growth and business tooling.
- **Forge**: a native IDE with a grid of real terminals running AI coding agent CLIs that coordinate as a crew.

## The app is one guided path (decided 2026-12-11)

StartIt is for people who do not code: "find out if anyone wants your idea". Five steps (`src/lib/journey.ts`), each page saying what to do now, why, when it is done and what comes next. Coding tools stay hidden unless "Developer mode" is on in Settings. Do not add pages or menu items without a place on the path. Design rules (redesigned 2026-12-27; tokens and controls in `src/styles.css`, shell and pages in `src/app.css`): it is an app, not a landing page, so screens show the owner's own work and never explain themselves; help sits behind the Help button. Dark frame, large panels 8px apart, one typeface (Host Grotesk, 400/500), orange only for the next step, one filled button per panel; anything secondary goes in `<More>`. No codes, ids, hashes or model names on screen; one name for each thing; sentence case, no all-caps labels. Motion is under 300 ms, never on keyboard jumps, and off when Windows asks for reduced motion. The owner reads plain names (Idea, Review, Website, Design, Share, People, Customer quotes, Advice), not the feature names below, which are for code and docs. Names on screen: reviewers are Critic, Supporter, Realist; AI helpers are Planner, Builder, Checker; Developer mode pages are Files, Search, Saved versions (git), AI helpers (Bays), To-do (Board), Progress, Checks (Tests), Websites (Deploy), Posts (Shiplog), Activity (Audit). Every name goes through `src/lib/names.ts`, activity through `src/lib/readable.ts`, errors through `src/lib/errors.ts`; every AI call passes a plain `purpose`, shown in Settings under "AI requests". Long lists use `components/SearchList.tsx`.

## Feature names (use these in code and docs)

| Name | What it is |
|---|---|
| Launchpad | Founder OS (business side) |
| Forge | IDE (dev side) |
| Spark Session | Conversational idea interview that builds and maintains the founder brief |
| War Room | Adversarial board of three personas: Skeptic, Champion, Operator |
| Liftoff Score | 0–100 venture viability score from the War Room |
| Cofounder | Chat co-pilot with full venture context |
| Nightshift | Autonomous background agent (agendas, calendar, event radar, comment drafting, approval queue) |
| Prospector | ICP drafting + live-web lead search with source evidence |
| Moodboard | Extracts design tokens from reference sites to drive landing-page generation |
| Signal | Outreach engine (email sequences, social content, tracking) |
| Raise Room | Investor materials generated from venture data |
| Bays | Grid of real PTY terminals, each running an agent CLI (Claude Code, Codex, OpenCode, custom) |
| Squad | Agent crew: Lead (plans/assigns), Makers (implement), Critic (reviews) |
| Relay | Shared agent message bus |
| Claims | Path-based file leases that stop agents editing the same files |
| Gatekeeper | Pre-commit secret scanner that blocks commits with credentials |
| Shiplog | Turns git commits into build-in-public posts with an approval queue |

## Planned architecture

- **Desktop shell**: Tauri + Rust backend, React + TypeScript frontend, Monaco editor, a terminal renderer.
- **Local source of truth**: SQLite. Optional Postgres/Supabase sync later.
- **Core platform services** that every module uses: model gateway, agent orchestration (Squad/Relay/Claims), tool execution, PTY management, git integration, event bus, background jobs.
- Modules talk through defined interfaces so each subsystem can be replaced independently.

### Cross-cutting decisions for v1

- **Model gateway**: provider-independent (Anthropic, OpenAI, Gemini, local/OpenAI-compatible), BYOK, per-task model selection, automatic fallback, cost/latency tracking. Keys live in the OS keychain, never in SQLite, logs, prompts, or Relay messages.
- **Approval checkpoints + audit log**: every autonomous action writes an execution record; destructive actions and anything published or sent externally wait for explicit approval. There is a human override / emergency stop.
- **Verified completion**: an agent task is only "done" after real tests/builds pass; record the outcome.
- **Deferred**: persistent cross-project memory layer (Phase 7).

## Build order

Foundation first. Phases:
1. Foundation: desktop shell, editor, file explorer, real terminal, git, local persistence, model gateway, basic assistant.
2. Agent IDE: Bays, agent CLIs, Relay, Squad, Claims, scheduled prompts, Gatekeeper.
3. Dev ops: Kanban, dashboard, Shiplog, Vercel deployments, automated test/review.
4. Launchpad core: Spark Session, venture memory, War Room, Cofounder, Moodboard, landing pages + lead capture.
5. Growth: CRM, Prospector, Signal, social publishing, Raise Room, testimonials, analytics.
6. Nightshift: calendar, event radar, comment scout, weekly agenda, approval queue, background execution.
7. Advanced: cross-project memory, self-improving workflows, research engine, financial intelligence, local models.

## Non-negotiable rules from the spec

- **Made for a non-technical owner.** Every screen must be understandable without technical knowledge: plain words (no jargon such as "IPC", "PTY", "token scope" without explanation), and clear step-by-step directions wherever the user can do something ("what this is, what to do next, where to get what you need"). Empty states say exactly what to do. Every key or account the app needs is entered in one place, the Keys page, with directions for getting it.

- Build working functionality, not mock UIs. Every button does what it says.
- No fabricated metrics, demo data, or placeholder success messages. Dashboards show real data only.
- Agents run real commands on real files; long-running tasks survive UI navigation and recover where possible.
- Concurrent agents must not corrupt shared files (enforce via Claims).
- Integrations use real APIs or documented local interfaces only.
- Prospector never invents contact details or guesses emails; mark verified vs unverified.
- Financial figures distinguish actuals from estimates.
- The system never silently rewrites its own core instructions or security policies.
- Don't call a feature complete until it has been tested.
