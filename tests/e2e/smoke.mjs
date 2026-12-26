// Drives the real running app over the WebView2 DevTools protocol.
//
//   1. Start the app with a throwaway profile and remote debugging (PowerShell):
//        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"
//        npm run tauri -- dev --config tests/e2e/tauri.e2e.json
//   2. node tests/e2e/smoke.mjs
//
// It opens a temporary git repository, so it never touches your projects.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";

const PORT = 9222;
const database = join(process.env.APPDATA, "dev.startit.e2e", "startit.db");

async function connect() {
  for (let i = 0; i < 600; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = targets.find((t) => t.type === "page" && /localhost:142[0-9]|tauri.localhost/.test(t.url));
      if (page && existsSync(database)) return page.webSocketDebuggerUrl;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("the app did not start");
}

const socket = new WebSocket(await connect());
await new Promise((r) => (socket.onopen = r));
let nextId = 0;
const waiting = new Map();
const problems = [];
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) waiting.get(message.id)?.(message);
  else if (message.method === "Runtime.exceptionThrown")
    problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
  else if (message.method === "Log.entryAdded" && message.params.entry.level === "error" && !/^Blocked script execution in 'about:srcdoc'/.test(message.params.entry.text)) // the locked-down website preview refusing Tauri's own script
    problems.push(message.params.entry.text);
};
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++nextId;
    waiting.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });

async function page(expression) {
  const reply = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (reply.result.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception.description);
  return reply.result.result.value;
}

async function until(expression, what) {
  for (let i = 0; i < 100; i++) {
    if (await page(expression)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const click = (selector, text) =>
  page(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
      .find((e) => e.textContent.trim().startsWith(${JSON.stringify(text)}));
    if (!el) throw new Error("no element: " + ${JSON.stringify(text)});
    el.click();
    return true;
  })()`);

const sees = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;

function check(condition, name) {
  console.log(`${condition ? "ok  " : "FAIL"} ${name}`);
  if (!condition) process.exitCode = 1;
}

// A throwaway repository registered as the most recent workspace.
const repo = mkdtempSync(join(tmpdir(), "startit-e2e-"));
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
git("init", "-q");
git("config", "user.name", "e2e");
git("config", "user.email", "e2e@example.invalid");
git("config", "core.autocrlf", "false");
git("config", "commit.gpgsign", "false");
writeFileSync(join(repo, "hello.ts"), "export const greeting = 'hello';\n");
const db = new DatabaseSync(database);
db.prepare("INSERT INTO workspaces(id,root,opened_at) VALUES(?,?,?)").run(`e2e-${Date.now()}`, repo, Date.now());
db.close();

await send("Runtime.enable");
await send("Log.enable");
await send("Page.enable");
problems.length = 0; // enabling replays old log entries; only count this run's
// Pretend this is the very first launch: the guided path is shown and the coding tools are off.
await page(`localStorage.clear()`);
await send("Page.reload");
await new Promise((r) => setTimeout(r, 1500));

// Chromium only sends window focus events to a focused window; a test run may not have one.
const focus = () => page(`window.dispatchEvent(new Event("focus"))`);

await until(`!!document.querySelector(".start .first, .start [data-step]")`, "Home");
check(await page(`document.querySelectorAll(".path-rail button[data-state]").length === 5 && !document.querySelector(".rail-switch")`), "a first launch shows the five-step path and no coding tools");
check(await page(`document.querySelector('.start [data-step="page"]')?.dataset.done !== "true"`), "Home does not claim a page was published");

// This script tests the coding half, so turn it on.
await page(`localStorage.setItem("startit.codeMode", "1")`);
await send("Page.reload");
await new Promise((r) => setTimeout(r, 1500));
await until(`!!document.querySelector(".rail-switch input")`, "coding tools");
await click(".rail-switch input", "");
await click(".rail button", "Files");
await until(sees("hello.ts"), "file tree");
check(await page(`!!document.querySelector('aside [data-howto="files"]')`), "Files page shows its help box");
check(true, "workspace restored and file tree listed");

await click(".row-main", "hello.ts");
await until(`document.querySelector(".monaco-editor .view-lines")?.innerText.includes("greeting")`, "editor");
check(true, "file opens in Monaco");

// Type into Monaco and save with Ctrl+S.
await page(`document.querySelector(".monaco-editor textarea, .monaco-editor .native-edit-context").focus()`);
await send("Input.insertText", { text: "// typed by e2e\n" });
await until(`document.querySelector(".tab.active").textContent.includes("●")`, "dirty marker");
for (const type of ["keyDown", "keyUp"])
  await send("Input.dispatchKeyEvent", { type, modifiers: 2, key: "s", code: "KeyS", windowsVirtualKeyCode: 83 });
await until(`!document.querySelector(".tab.active").textContent.includes("●")`, "save");
check(readFileSync(join(repo, "hello.ts"), "utf8").startsWith("// typed by e2e"), "Ctrl+S writes to disk");

writeFileSync(join(repo, "old-name.txt"), "keep me");
await page(`document.querySelector('[aria-label="Look for new files"]').click()`);
await until(`!!document.querySelector('[aria-label="Rename old-name.txt"]')`, "rename button");
await page(`document.querySelector('[aria-label="Rename old-name.txt"]').click()`);
await until(`!!document.querySelector(".dialog input")`, "rename dialog");
await page(`document.querySelector(".dialog input").focus()`);
await send("Input.insertText", { text: "new-name.txt" });
await click(".dialog button", "Rename");
await until(`!!document.querySelector('[aria-label="Rename new-name.txt"]')`, "renamed file in the list");
check(!existsSync(join(repo, "old-name.txt")) && readFileSync(join(repo, "new-name.txt"), "utf8") === "keep me", "rename moves the file on disk");

await click(".tab-add", "New terminal");
await until(`!!document.querySelector(".xterm-rows")`, "terminal");
await new Promise((r) => setTimeout(r, 4000));
await page(`document.querySelector(".xterm-helper-textarea").focus()`);
await send("Input.insertText", { text: "Set-Content from-terminal.txt ('pty-' + (6*7))" });
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
for (let i = 0; i < 75 && !existsSync(join(repo, "from-terminal.txt")); i++)
  await new Promise((r) => setTimeout(r, 200));
check(
  existsSync(join(repo, "from-terminal.txt")) && readFileSync(join(repo, "from-terminal.txt"), "utf8").includes("pty-42"),
  "terminal runs a real command",
);

await click(".rail button", "Saved versions");
await focus();
await until(sees("from-terminal.txt"), "git status");
check(await page(`!!document.querySelector('aside [data-howto="git"]')`), "Git page shows its help box");
for (const file of ["hello.ts", "from-terminal.txt"]) {
  await until(`document.querySelector('[aria-label="Include in the next version: ${file}"]')?.disabled === false`, `plus button for ${file}`);
  await page(`document.querySelector('[aria-label="Include in the next version: ${file}"]').click()`);
  await until(`!!document.querySelector('[aria-label="Remove from the next version: ${file}"]')`, `stage ${file}`);
}
await page(`(() => {
  const box = document.querySelector("aside textarea");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, "e2e commit");
  box.dispatchEvent(new Event("input", { bubbles: true }));
})()`);
await click("button.primary", "Save a version with 2 files");
await until(sees("E2e commit"), "history");
check(git("log", "--format=%s").trim() === "e2e commit", "commit from the Git panel");

await click(".rail button", "Search");
check(await page(`!!document.querySelector('aside [data-howto="search"]')`), "Search page shows its help box");
await page(`(() => {
  const box = document.querySelector("aside input");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(box, "greeting");
  box.dispatchEvent(new Event("input", { bubbles: true }));
  box.form.requestSubmit();
})()`);
await until(`/hello\\.ts,? (line )?2/.test(document.body.innerText)`, "search hit");
check(true, "search finds text with its line");

const outside = await page(
  `window.__TAURI_INTERNALS__.invoke("fs_read", { workspaceId: "nope", path: "x" }).then(() => "read", String)`,
);
check(outside.includes("unknown workspace"), "IPC rejects an unknown workspace");

// A local stand-in for a model API, so chat, fallback and edit approval run for real without a key.
const reply = "Here is the change:\n```ts\nexport const greeting = 'hi from the model';\n```\n";
const model = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const event = (body) => response.write(`data: ${JSON.stringify(body)}\n\n`);
  event({ choices: [{ delta: { content: reply } }] });
  event({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 8 } });
  response.end("data: [DONE]\n\n");
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const ipc = (command, args) =>
  page(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args ?? {})})`);
const removeProviders = async () => {
  for (const p of await ipc("provider_list")) await ipc("provider_delete", { id: p.id });
};
await removeProviders();
const provider = (label, port, priority) => ({
  provider: { id: "", kind: "openai_compatible", label, base_url: `http://127.0.0.1:${port}/v1`, model: "test-model", priority, enabled: true, input_price: null, output_price: null },
  apiKey: null,
});
await ipc("provider_save", provider("Offline", 9, 1));
await ipc("provider_save", provider("Local test", model.address().port, 2));

await click(".rail button", "Files");
await until(`[...document.querySelectorAll(".row-main")].some((e) => e.textContent.trim() === "hello.ts")`, "file tree");
await click(".row-main", "hello.ts");
await page(`(() => {
  const box = document.querySelector("aside.right textarea");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, "change the greeting");
  box.dispatchEvent(new Event("input", { bubbles: true }));
})()`);
await click("aside.right button", "Send");
await until(sees("Show this as a change to hello.ts"), "model reply");
check(true, "chat streams a reply after falling back from an unreachable provider");
const before = readFileSync(join(repo, "hello.ts"), "utf8");
await click(".code button", "Show this as a change to hello.ts");
await until(sees("Use this change"), "diff review");
check(readFileSync(join(repo, "hello.ts"), "utf8") === before, "nothing is written before approval");
await click(".diff-bar button", "Use this change");
await until(sees("Changed hello.ts as suggested"), "apply");
check(readFileSync(join(repo, "hello.ts"), "utf8").includes("hi from the model"), "approved edit is written");
await removeProviders();
await ipc("chat_clear", { workspaceId: (await ipc("workspace_last")).id });
model.close();

// A kept editor model must not show stale text after the file changed behind a diff view.
await click(".rail button", "Saved versions");
await focus();
await until(`!!document.querySelector('.row-main[title^="hello.ts"]')`, "changed file");
await page(`document.querySelector('.row-main[title^="hello.ts"]').click()`);
await until(`!!document.querySelector(".monaco-diff-editor")`, "diff view");
writeFileSync(join(repo, "hello.ts"), "export const greeting = 'changed outside';\n");
await page(`document.querySelector('[aria-label="Check again for changes"]').click()`);
await new Promise((r) => setTimeout(r, 1500));
await page(`[...document.querySelectorAll(".tab button")].find((b) => b.textContent.trim() === "hello.ts").click()`);
await until(
  `document.querySelector(".monaco-editor .view-lines")?.innerText.replace(/\\s/g, " ").includes("changed outside")`,
  "fresh content",
);
check(true, "editor shows outside changes after a diff view");

await click(".rail button", "Activity");
await until(sees("This record is complete"), "audit verification");
check(await page(`!!document.querySelector('[data-howto="audit"]')`), "Audit page shows its help box");
check(await page(sees("Saved a version")), "audit log records the commit and verifies");
check(await page(sees("Changed a file")), "audit log records the approved assistant edit");

await click(".rail button", "Settings");
await until(sees("Keep running when I close the window"), "settings");
check(true, "settings page loads");
await click(".rail button", "Keys");
await until(sees("Keys are kept in this computer"), "keys page");
check(await page(`!!document.querySelector('[data-howto="keys"]')`), "Keys page shows its help box");
check(true, "keys page loads (where model providers are added)");
await click(".rail button", "Files");

const settle = () => new Promise((r) => setTimeout(r, 1500));

// Phase 2: a stand-in agent CLI that behaves like a real one, driven through the UI.
const field = (label) =>
  `[...document.querySelectorAll(".agents label")].find((l) => l.offsetParent && l.textContent.trim().startsWith(${JSON.stringify(label)})).querySelector("input,select,textarea")`;
const fill = (label, value) =>
  page(`(() => {
    const el = ${field(label)};
    const proto = el.tagName === "SELECT" ? HTMLSelectElement.prototype : el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  })()`);
const appears = async (file, ms = 60000) => {
  for (let i = 0; i < ms / 200 && !existsSync(join(repo, file)); i++) await new Promise((r) => setTimeout(r, 200));
  await new Promise((r) => setTimeout(r, 300));
  // Windows PowerShell writes redirected output as UTF-16.
  return existsSync(join(repo, file)) ? readFileSync(join(repo, file), "utf8").replaceAll(" ", "") : "";
};
const workspaceId = (await ipc("workspace_last")).id;
const agentState = () => ipc("agents_state", { workspaceId });

writeFileSync(
  join(repo, "agent.ps1"),
  `Write-Host 'Ready>'
$prompt = Read-Host
Set-Content got-prompt.txt $prompt
$id = ($prompt -split ' ')[-1]
startit-cli task start $id *> start.txt
startit-cli task done $id 'first try' *> submit.txt
while (-not (startit-cli task list | Select-String 'failed:')) { Start-Sleep 1 }
Set-Content done.txt yes
startit-cli task done $id 'second try' *>> submit.txt
startit-cli relay send all 'work finished' *> relay.txt
startit-cli approve request deploy 'ship it' *> approval.txt
Set-Content agent-finished.txt yes
`,
);

await click(".rail button", "AI helpers");
await until(sees("Helpers you start work here"), "agents view");
check(await page(`!!document.querySelector('[data-howto="agents-helpers"]')`), "Helpers shows its help box");
const tab = (name) => click('.agents [role="tab"]', name);
await tab("Safety");
check(await page(`!!document.querySelector('[data-howto="agents-safety"]')`), "Safety shows its help box");
await click(".agents button", "Turn on");
for (let i = 0; i < 50 && !existsSync(join(repo, ".git", "hooks", "pre-commit")); i++) await new Promise((r) => setTimeout(r, 200));
check(existsSync(join(repo, ".git", "hooks", "pre-commit")), "git hooks installed");

// The owner says how work is checked on the Checks page.
await click(".rail button", "Checks");
await until(`!!document.querySelector(".check-now input")`, "checks page");
await page(`(() => {
  const box = document.querySelector(".check-now input");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(box, "if exist done.txt (exit /b 0) else (exit /b 1)");
  box.dispatchEvent(new Event("input", { bubbles: true }));
})()`);
await settle();
await click(".check-now button", "Save");
await until(sees("Not checked yet"), "saved check");
await ipc("board_create", { workspaceId, card: { title: "make done.txt", detail: "", assignee: "worker", priority: 2, paths: [], depends_on: [] } });
await click(".rail button", "To-do");
await until(sees("make done.txt"), "task card");
const taskId = (await agentState()).tasks[0].id;

await click(".rail button", "AI helpers");
await tab("Helpers");
await settle();
await fill("AI program", await page(`[...document.querySelectorAll(".agents option")].find((o) => o.textContent.startsWith("Another program")).value`));
await page(`document.querySelectorAll(".agents details").forEach((d) => (d.open = true))`);
await fill("Command that starts it", "./agent.ps1");
await fill("Name for this helper", "worker");
await fill("What should it do?", `please do task ${taskId}`);
await click(".agents button", "Start helper");
await until(`!!document.querySelector(".bay .xterm-rows")`, "bay terminal");
check((await appears("got-prompt.txt")).includes(`please do task ${taskId}`), "prompt typed once the CLI was ready");

await until(`!!document.querySelector(".rail").textContent.includes("AI helpers (1)")`, "approval badge");
check(true, "an agent's approval request shows on the rail");
check(existsSync(join(repo, "done.txt")), "failed verification sent the task back to the agent");
let verified;
for (let i = 0; i < 100 && verified?.status !== "done"; i++) {
  await new Promise((r) => setTimeout(r, 200));
  verified = (await agentState()).tasks.find((t) => t.id === taskId);
}
check(verified.status === "done" && verified.note.includes("passed"), "task is done only after the test command passed");
check((await agentState()).claims.length === 0, "no claims left behind");

await tab("Inbox");
await until(sees("work finished"), "relay message");
check(await page(`!!document.querySelector('[data-howto="agents-inbox"]')`), "Inbox shows its help box");
check(true, "relay message from the agent is shown");
await click(".agents button", "Allow");
check((await appears("agent-finished.txt")).includes("yes"), "agent continued after approval");
check((await appears("approval.txt")).includes("approved"), "agent received the approval");

// Gatekeeper, from the app and from a terminal.
writeFileSync(join(repo, "leak.txt"), `key = AKIA${"ABCDEFGHIJKLMNOP"}\n`);
git("add", "leak.txt");
const blocked = await page(
  `window.__TAURI_INTERNALS__.invoke("git_commit", { workspaceId: ${JSON.stringify(workspaceId)}, message: "leak" }).then(() => "committed", String)`,
);
check(blocked.includes("leak.txt:1"), "app commit blocked with the exact line");
let hook = "";
try {
  git("commit", "-m", "leak");
} catch (e) {
  hook = String(e.stderr);
}
check(hook.includes("Gatekeeper blocked"), "terminal commit blocked by the hook");
git("rm", "--cached", "-q", "leak.txt");

// A prompt cmd.exe would re-parse is typed instead of being put on the command line.
writeFileSync(join(repo, "typed.ps1"), "$line = Read-Host 'Ready'\nSet-Content typed.txt \"$args|$line\"\n");
await ipc("bay_open", {
  workspaceId,
  name: "typed",
  spec: { command: "./typed.ps1", prompt_flag: "", ready_text: "" },
  prompt: "a&b 100%",
});
check((await appears("typed.txt")).trim() === "|a&b 100%", "unsafe prompt is typed, not passed as an argument");

writeFileSync(join(repo, "scheduled.ps1"), "Set-Content scheduled.txt $args[0]\n");
await ipc("schedule_add", {
  workspaceId,
  schedule: {
    title: "e2e schedule",
    spec: { command: "./scheduled.ps1", prompt_flag: "", ready_text: "" },
    squad: false,
    prompt: "run the \"nightly\" check",
    next_run: Date.now() + 1000,
    every_minutes: null,
    enabled: true,
  },
});
await tab("Scheduled");
check(await page(`!!document.querySelector('[data-howto="agents-scheduled"]')`), "Schedules shows its help box");
check((await appears("scheduled.txt")).includes("run the 'nightly' check"), "scheduled prompt ran in a new Bay");
await until(sees("Finished"), "schedule result");
check(true, "schedule result is recorded");
check(await ipc("audit_verify"), "audit chain is intact with two processes writing");

const agentShot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(join(tmpdir(), "startit-e2e-schedules.png"), Buffer.from(agentShot.result.data, "base64"));
await tab("Helpers");
await new Promise((r) => setTimeout(r, 1000));
const bayShot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(join(tmpdir(), "startit-e2e-bays.png"), Buffer.from(bayShot.result.data, "base64"));
await click(".rail button", "Files");

await page(`window.__TAURI_INTERNALS__.invoke("emergency_stop")`);
check((await agentState()).bays.length === 0, "emergency stop clears every Bay");
check((await page(`window.__TAURI_INTERNALS__.invoke("pty_list")`)).length === 0, "emergency stop ends every terminal");
await settle();
check(await page(`!!document.querySelector('[data-howto="terminal"]')`), "terminal panel explains itself when none is open");
check(await page(`document.querySelector(".stop").title.length > 10 && document.querySelector("footer").innerText.includes("Terminal")`), "footer buttons have plain labels");

const shot = await send("Page.captureScreenshot", { format: "png" });
const image = join(tmpdir(), "startit-e2e.png");
writeFileSync(image, Buffer.from(shot.result.data, "base64"));
console.log(`screenshot: ${image}`);

check(problems.length === 0, "no page errors");
if (problems.length) console.log(problems.join("\n"));
socket.close();
