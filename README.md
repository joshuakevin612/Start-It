# StartIt

StartIt is a local-first desktop app for founders and builders, made with Tauri, Rust, React and TypeScript. This repository has Phase 1 (code editor, file explorer, real terminals, git, local storage, model gateway and assistant) and Phase 2 (the agent IDE).

## What works today

- Open a folder as a workspace; the last one reopens on launch.
- File explorer and Monaco editor with tabs and Ctrl+S save.
- Real PTY terminals in the bottom panel.
- Git panel: status, stage, unstage, commit, history.
- Search across workspace files, showing line numbers.
- Assistant chat streamed from a model provider. Proposed edits show as a diff and are written only after approval.
- Model providers (OpenAI-compatible, Anthropic, OpenAI, Gemini) with priorities; a failed request falls back to the next provider.
- Audit log: file writes, git changes, terminal open and close and model replies are recorded (not what you type in a terminal) in an append-only, hash-chained log that the Audit page can verify.
- Bays: a grid of terminals running agent CLIs (Claude Code, Codex, OpenCode or any command).
- Squad: a Lead, Makers and a Critic that coordinate through `startit-cli` (tasks, messages, file claims). A task is done only after your test command passes.
- Approvals, scheduled prompts, and Gatekeeper, which blocks commits containing credentials.
- Emergency stop closes every terminal and agent, pauses schedules, rejects open approvals and cancels model requests.

The Claude Code, Codex and OpenCode presets have not yet been tried against those CLIs.

## Prerequisites (Windows)

- Node.js 24
- Rust via rustup, with the default MSVC toolchain
- Visual Studio 2022 Build Tools with the "Desktop development with C++" workload
- Git on PATH
- WebView2 runtime

## Commands

Install dependencies:
```powershell
npm install
```

Run the app in development mode:
```powershell
npm run tauri dev
```

Build the Windows installer (NSIS), including `startit-cli`:
```powershell
npm run bundle
```

Run the frontend tests (Vitest):
```powershell
npm test
```

Run the Rust tests:
```powershell
cargo test --workspace
```

Run Clippy on all targets:
```powershell
cargo clippy --workspace --all-targets
```

End-to-end smoke test, step 1 (leave it running; it uses a temporary git repository):
```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"
npm run tauri -- dev --config tests/e2e/tauri.e2e.json
```

Smoke test, step 2 (in a second window):
```powershell
node tests/e2e/smoke.mjs
```

## Data and secrets

- The database is `startit.db` in `%APPDATA%\dev.startit.desktop`. The end-to-end run uses `%APPDATA%\dev.startit.e2e`.
- API keys are stored in Windows Credential Manager under the service name `StartIt`, never in SQLite or logs.

## Layout

- `src/`: React frontend. `App.tsx` is the shell, `ipc.ts` wraps Tauri calls, `store.ts` holds state, `features/` has one component per panel.
- `src-tauri/`: Tauri app. `commands.rs` holds the IPC commands; `lib.rs` and `main.rs` set up the app.
- `crates/startit-core/src/`: platform services with no Tauri types: `db.rs`, `audit.rs`, `gate.rs`, `fsops.rs`, `paths.rs`, `git.rs`, `pty.rs`, `secrets.rs`, `gateway/`.
- `tests/e2e/`: `smoke.mjs` and the end-to-end Tauri config.
- `PROJECT_CONTEXT.md`: product spec and phase plan. `CLAUDE.md`: guidance for AI coding sessions.
