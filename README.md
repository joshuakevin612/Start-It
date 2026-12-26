# StartIt

**Find out if anyone wants your idea, before you spend months on it.**

StartIt is a Windows app for people with a business idea who do not code. It takes you from one sentence to a real website that collects sign-ups, one step at a time.

1. **Idea.** Describe it in your own words. StartIt asks questions and writes it up.
2. **Review.** Three AI reviewers (Critic, Supporter, Realist) challenge it and give it a score.
3. **Website.** StartIt writes a one-page website. You change what you like, then publish it.
4. **Share.** Drafts for telling people about it.
5. **People.** Everyone who signs up, and who to talk to next.

Your work is saved on your own computer. Nothing is published or sent until you say yes.

## Install

1. Download `StartIt_0.1.0_x64-setup.exe` from [Releases](https://github.com/joshuakevin612/Start-It/releases).
2. Open it. This is an early version without a paid signing certificate, so Windows may say it protected your PC. If you are happy to go on, choose **More info**, then **Run anyway**.
3. Open StartIt and go to **Keys**. It shows where to get an AI key, which it needs before it can write anything.

Publishing a website also needs a free Vercel account.

## What has and has not been tried

- Run with real accounts: the idea interview, the review, advice, copying a look from a website, writing a website, publishing it to Vercel, and collecting sign-ups.
- Tested only against stand-ins so far: sending with Gmail, posting to LinkedIn, finding companies, social drafts, investor papers and events.
- **Developer mode** (in Settings) adds a code editor, terminals, saved versions and AI coding helpers. The Claude Code, Codex and OpenCode presets have not been tried against those programs.

The rest of this file is for people working on the code. It is made with Tauri, Rust, React and TypeScript.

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
- `crates/startit-devops/`: to-do board, checks, websites and posts.
- `crates/startit-launchpad/`: idea, review, website, people and growth tools.
- `crates/startit-cli/`: the small program AI helpers and git hooks run.
- `tests/e2e/`: tests that click through the real app.
- `CLAUDE.md`: guidance for AI coding sessions.
