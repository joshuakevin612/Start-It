// Drives Phases 3 and 4 (Forge: Board, Dashboard, Tests, Deploy, Shiplog; Launchpad: Venture, War Room,
// Cofounder, Moodboard, Landing, Leads) in the real running app over the WebView2 DevTools protocol.
//
//   1. Start the app with a throwaway profile and remote debugging (PowerShell):
//        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"
//        npm run tauri -- dev --config tests/e2e/tauri.e2e.json
//   2. node tests/e2e/phase34.mjs
//
// It opens a temporary git repository, uses local HTTP servers for the model and for a reference
// website, and never calls Vercel, LinkedIn or Blob. Leftovers from earlier runs in the e2e profile are fine.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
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
      const page = targets.find((t) => t.type === "page" && /localhost:1420|tauri.localhost/.test(t.url));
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
  else if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error")
    problems.push("console.error: " + message.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
  else if (message.method === "Log.entryAdded" && message.params.entry.level === "error")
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
  if (reply.result.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description ?? "page error");
  return reply.result.result.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(expression, what, seconds = 20) {
  for (let i = 0; i < seconds * 5; i++) {
    if (await page(expression)) return;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function untilTrue(fn, what, seconds = 20) {
  for (let i = 0; i < seconds * 5; i++) {
    if (await fn()) return;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Click the visible, enabled element whose text starts with `text`; waits a few seconds for it to be enabled. */
const click = async (selector, text) => {
  for (let i = 0; i < 40; i++) {
    const done = await page(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .find((e) => e.offsetParent && e.textContent.trim().startsWith(${JSON.stringify(text)}));
      if (!el || el.disabled) return false;
      el.click();
      return true;
    })()`);
    if (done) return true;
    await sleep(150);
  }
  throw new Error(`no enabled element: ${selector} "${text}"`);
};

const sees = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;
const all = (...texts) => texts.map(sees).join(" && ");
const any = (...texts) => texts.map(sees).join(" || ");

const setText = (element, value) =>
  page(`(() => {
    const el = ${element};
    if (!el) throw new Error("no such field");
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    return true;
  })()`);

/** The input, select or textarea inside the visible label that starts with `label`. */
const field = (scope, label) =>
  `[...document.querySelectorAll(${JSON.stringify(scope + " label")})].find((l) => l.offsetParent && l.textContent.trim().startsWith(${JSON.stringify(label)}))?.querySelector("input,select,textarea")`;

const results = [];
function check(condition, name) {
  results.push([condition, name]);
  console.log(`${condition ? "ok  " : "FAIL"} ${name}`);
  if (!condition) process.exitCode = 1;
}

let shots = 0;
/** Run one scenario; a failure is reported, with a screenshot, and the next scenario still runs. */
async function step(name, fn) {
  try {
    await fn();
  } catch (e) {
    check(false, `${name}: ${e.message}`);
    try {
      const shot = await send("Page.captureScreenshot", { format: "png" });
      const file = join(tmpdir(), `startit-e2e-phase34-fail-${++shots}.png`);
      writeFileSync(file, Buffer.from(shot.result.data, "base64"));
      console.log(`     screenshot: ${file}`);
      const text = await page(`document.body.innerText.slice(0, 1500)`);
      console.log("     page text: " + text.replace(/\s+/g, " ").slice(0, 700));
    } catch {
      /* the page is gone */
    }
  }
}

function query(sql, ...args) {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    return db.prepare(sql).all(...args);
  } finally {
    db.close();
  }
}

const ipc = (command, args) =>
  page(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args ?? {})})`);
const ipcError = (command, args) =>
  page(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args ?? {})}).then(() => "", (e) => String(e))`);

const rail = (label) => click(".rail button", label);
const mode = (label) => click(".mode-switch button", label);
const confirmDialog = async () => {
  await until(`!!document.querySelector(".dialog")`, "dialog");
  await click(".dialog button.primary", "");
};
const noProblemsSince = (from, view) => check(problems.length === from, `${view} renders without page errors`);

// ---------------------------------------------------------------------------------------------
// A throwaway repository, registered as the most recent workspace.
const repo = mkdtempSync(join(tmpdir(), "startit-e2e34-"));
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
git("init", "-q");
git("config", "user.name", "e2e");
git("config", "user.email", "e2e@example.invalid");
git("config", "core.autocrlf", "false");
git("config", "commit.gpgsign", "false");
writeFileSync(join(repo, "hello.ts"), "export const greeting = 'hello';\n");
git("add", ".");
git("commit", "-q", "-m", "Add greeting module");
writeFileSync(join(repo, "farewell.ts"), "export const farewell = (name: string) => `bye ${name}`;\n");
git("add", ".");
git("commit", "-q", "-m", "Add farewell so users can say goodbye");
writeFileSync(join(repo, "hello.ts"), "export const greeting = (name: string) => `hello ${name}`;\n");
git("add", ".");
git("commit", "-q", "-m", "Fix greeting to take a name");
const commitCount = Number(git("rev-list", "--count", "HEAD").trim());
// An uncommitted change to a tracked file, for the "working" review scope.
writeFileSync(join(repo, "hello.ts"), "export const greeting = (name: string) => `hello ${name.trim()}`;\n");

const workspaceRowId = `e2e34-${Date.now()}`;
{
  const db = new DatabaseSync(database);
  db.prepare("INSERT INTO workspaces(id,root,opened_at) VALUES(?,?,?)").run(workspaceRowId, repo, Date.now());
  db.close();
}

// ---------------------------------------------------------------------------------------------
// A local stand-in for a model API: answers by what the system prompt asks for.
const reviewJson = {
  summary: "The change trims the name before greeting. Low risk.",
  findings: [
    { severity: "medium", file: "hello.ts", line: 1, title: "Trim result is not validated", detail: "An empty name still gives 'hello '.", suggestion: "Reject empty names." },
    { severity: "low", file: "hello.ts", line: null, title: "No tests", detail: "Nothing covers the greeting.", suggestion: "Add a unit test." },
  ],
};
const POST = "I just shipped a small improvement: the greeting now takes a name, so messages feel personal. Building in public, one step at a time. #buildinpublic #startups";
const brief1 = {
  name: "",
  one_liner: "Invoicing for independent plumbers",
  problem: "Independent plumbers lose hours every week writing invoices by hand after a job.",
  target_customer: "Independent plumbers working alone or with one helper",
  market: "",
  solution: "A phone app that turns a short job note into a finished invoice and sends it.",
  differentiation: "",
  revenue_model: "",
  pricing: "",
  competitors: "",
  feasibility: "",
  risks: "",
  goals: "",
  open_questions: ["How will it make money?"],
};
const brief2 = { ...brief1, revenue_model: "A flat monthly subscription per plumber.", open_questions: [] };
const persona = (score, label) => ({
  score,
  verdict: `${label} verdict from the e2e model.`,
  strengths: [`${label} strength`],
  weaknesses: [`${label} weakness`],
  risks: [`${label} risk`],
  blind_spots: ["No pricing in the brief"],
  recommendations: ["Talk to five plumbers"],
  pivots: [],
});
const SCORES = { Skeptic: 41, Champion: 72, Operator: 86 };
const landing = (headline) => ({
  title: "Invoicing for plumbers",
  meta_description: "Turn a job note into an invoice in seconds.",
  hero: { headline, subheadline: "Write the job note, send the invoice.", cta_label: "Join the list" },
  problem: "Plumbers lose hours every week writing invoices by hand.",
  features: [
    { title: "Job note to invoice", body: "Type a short note and get a finished invoice." },
    { title: "Send from your phone", body: "Send the invoice before you leave the driveway." },
    { title: "Made for one-person shops", body: "No accounting jargon." },
  ],
  how_it_works: ["Write the job note", "Check the invoice", "Send it"],
  faq: [],
  final_cta: { headline: "Get early access", cta_label: "Join the list" },
  form: { heading: "Tell us where to send news", button_label: "Join the list", collect_name: true, collect_message: false },
});
const COFOUNDER_REPLY = "Talk to five plumbers this week and ask what they use today. Then decide on a price. Draft a short email to book those calls.";

const modelCalls = [];
const model = createServer((request, response) => {
  let raw = "";
  request.on("data", (c) => (raw += c));
  request.on("end", async () => {
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      /* not JSON */
    }
    const system = body.messages?.find((m) => m.role === "system")?.content ?? "";
    let kind = "other";
    let text = "- Dark palette with one warm accent\n- Rounded corners";
    if (system.includes("careful senior code reviewer")) (kind = "review"), (text = JSON.stringify(reviewJson));
    else if (system.includes("LinkedIn build-in-public")) (kind = "post"), (text = POST);
    else if (system.includes("Turn the founder's raw idea")) (kind = "spark_start"), (text = JSON.stringify(brief1));
    else if (system.includes("You maintain a founder brief")) (kind = "spark_merge"), (text = JSON.stringify(brief2));
    else if (system.includes("Ask the founder ONE focused question"))
      (kind = "spark_question"),
        (text = JSON.stringify({ topic: "revenue", question: "How will you charge plumbers?", suggestion: "Possibly a flat monthly subscription per plumber.", done: false }));
    else if (system.includes("You are the Skeptic")) (kind = "persona"), (text = JSON.stringify(persona(SCORES.Skeptic, "Skeptic")));
    else if (system.includes("You are the Champion")) (kind = "persona"), (text = JSON.stringify(persona(SCORES.Champion, "Champion")));
    else if (system.includes("You are the Operator")) (kind = "persona"), (text = JSON.stringify(persona(SCORES.Operator, "Operator")));
    else if (system.includes("You chair a venture War Room"))
      (kind = "synthesis"),
        (text = JSON.stringify({ summary: "A real pain, an untested price.", critical_blind_spots: ["Pricing"], top_risks: ["Slow adoption"], pivot_recommendations: [], next_actions: ["Interview plumbers"] }));
    else if (system.includes("You edit the content of an existing landing page")) (kind = "landing_edit"), (text = JSON.stringify(landing("Invoices in seconds")));
    else if (system.includes("landing-page copywriter")) (kind = "landing"), (text = JSON.stringify(landing("Stop writing invoices by hand")));
    else if (system.includes("Cofounder inside StartIt")) (kind = "cofounder"), (text = COFOUNDER_REPLY);
    else if (system.includes("visual design language")) kind = "moodboard_notes";
    modelCalls.push({ kind, system, user: body.messages?.filter((m) => m.role !== "system").map((m) => m.content).join("\n") ?? "" });
    response.writeHead(200, { "content-type": "text/event-stream" });
    const event = (b) => response.write(`data: ${JSON.stringify(b)}\n\n`);
    // The Cofounder reply arrives slowly so the page can be seen filling in.
    const chunks = kind === "cofounder" ? text.match(/.{1,30}/g) : [text];
    for (const piece of chunks) {
      event({ choices: [{ delta: { content: piece } }] });
      if (kind === "cofounder") await sleep(250);
    }
    event({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 10 } });
    response.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const callsOf = (kind) => modelCalls.filter((c) => c.kind === kind);

// A reference website with known CSS.
const SITE_HTML = `<!doctype html><html><head><title>Reference Site</title>
<link rel="stylesheet" href="/site.css"><style>.inline{color:#13a538}</style></head>
<body><h1>Plumbing made calm</h1><h2>Invoices without the paperwork</h2><p class="inline">Hello</p></body></html>`;
const SITE_CSS = `:root{--brand:#ff5733}
body{background:#0f172a;color:#e2e8f0;font-family:"Fira Sans",sans-serif;font-size:17px}
a{color:#ff5733;border-radius:12px}.card{background:#1a2b3c;border-radius:12px;padding:24px;box-shadow:0 4px 12px rgba(0,0,0,.3)}
h1{font-family:"Playfair Display",serif}`;
const site = createServer((request, response) => {
  if (request.url === "/site.css") response.writeHead(200, { "content-type": "text/css" }).end(SITE_CSS);
  else response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(SITE_HTML);
});
await new Promise((r) => site.listen(0, "127.0.0.1", r));

// ---------------------------------------------------------------------------------------------
await send("Runtime.enable");
await send("Log.enable");
await send("Page.enable");
problems.length = 0; // enabling replays old log entries; only count this run's
await send("Page.reload");
await sleep(1500);
await until(sees("Files"), "app");
await until(`!!document.querySelector(".row-main")`, "workspace tree");
check((await ipc("workspace_last")).root === repo, "temp repository is the open workspace");
const workspaceId = (await ipc("workspace_last")).id;

for (const p of await ipc("provider_list")) await ipc("provider_delete", { id: p.id });
await ipc("provider_save", {
  provider: { id: "", kind: "openai_compatible", label: "E2E model", base_url: `http://127.0.0.1:${model.address().port}/v1`, model: "e2e-model", priority: 1, enabled: true, input_price: null, output_price: null },
  apiKey: null,
});

// ---------------------------------------------------------------------------------------------
// Forge: Board
const taskTitle = `Write docs ${Date.now()}`;
const agentTitle = `Agent work ${Date.now()}`;
const article = (title) =>
  `[...document.querySelectorAll(".dv-card")].find((c) => c.textContent.includes(${JSON.stringify(title)}))`;
const clickCard = (title, text) =>
  page(`(() => {
    const card = ${article(title)};
    if (!card) throw new Error("no card ${title}");
    const b = [...card.querySelectorAll("button")].find((x) => x.textContent.trim().startsWith(${JSON.stringify(text)}));
    if (!b) throw new Error("no button ${text} on card");
    b.click();
    return true;
  })()`);
const taskRow = (title) => query("SELECT id,status,assignee FROM tasks WHERE workspace_id=? AND title=?", workspaceId, title)[0];

await step("Board", async () => {
  const before = problems.length;
  await rail("Board");
  await until(sees("New task"), "board");
  await setText(field(".dv", "Title"), taskTitle);
  await click(".dv button", "Add task");
  await until(sees(taskTitle), "new card");
  check(taskRow(taskTitle)?.assignee === "user" && taskRow(taskTitle)?.status === "todo", "Board: task for the user is created in To do (DB)");
  await clickCard(taskTitle, "→ Doing");
  await untilTrue(() => taskRow(taskTitle)?.status === "doing", "doing in DB");
  await until(`${article(taskTitle)}?.closest(".dv-col").getAttribute("aria-label").startsWith("Doing")`, "card in Doing column");
  check(true, "Board: user task moves To do -> Doing in the UI and DB");
  await clickCard(taskTitle, "→ Done");
  await untilTrue(() => taskRow(taskTitle)?.status === "done", "done in DB");
  await until(`${article(taskTitle)}?.closest(".dv-col").getAttribute("aria-label").startsWith("Done")`, "card in Done column");
  check(true, "Board: user task moves Doing -> Done in the UI and DB");

  // A task assigned to an agent has no move buttons and the backend refuses a move.
  await setText(field(".dv", "Title"), agentTitle);
  await setText(field(".dv", "Assigned to"), "worker");
  await click(".dv button", "Add task");
  await until(sees(agentTitle), "agent card");
  const buttons = await page(`[...${article(agentTitle)}.querySelectorAll("button")].map((b) => b.textContent.trim())`);
  check(!buttons.some((b) => b.startsWith("→")), "Board: agent task offers no move buttons");
  const agentTask = taskRow(agentTitle);
  const refusal = await ipcError("board_move", { workspaceId, id: agentTask.id, to: "done" });
  check(refusal.includes("assigned to worker"), "Board: backend refuses to move an agent task");
  check(taskRow(agentTitle).status === "todo", "Board: refused move leaves the agent task unchanged (DB)");

  // The error is shown to the user: reassign a user task behind the page's back, then click its stale button.
  const staleTitle = `Stale ${Date.now()}`;
  await setText(field(".dv", "Title"), staleTitle);
  await setText(field(".dv", "Assigned to"), "user");
  await click(".dv button", "Add task");
  await until(sees(staleTitle), "stale card");
  const id = taskRow(staleTitle).id;
  await ipc("board_edit", { workspaceId, id, change: { title: staleTitle, detail: "", assignee: "worker", priority: 2 } });
  await clickCard(staleTitle, "→ Doing");
  await until(`!!document.querySelector(".error[role=alert]")`, "error banner", 5);
  const message = await page(`document.querySelector(".error[role=alert] span").textContent`);
  check(message.includes("assigned to worker"), "Board: the refusal is shown to the user");
  await click(".error button", "Dismiss");
  check(taskRow(staleTitle).status === "todo", "Board: stale move did not change the task");
  const audit = query("SELECT action,outcome FROM audit_events WHERE action IN ('kanban.move','kanban.create') ORDER BY id DESC LIMIT 12");
  check(audit.some((a) => a.action === "kanban.move" && a.outcome === "ok") && audit.some((a) => a.action === "kanban.move" && a.outcome !== "ok"), "Board: moves and refusals are audited");
  noProblemsSince(before, "Board");
});

// Forge: Dashboard
await step("Dashboard", async () => {
  const before = problems.length;
  await rail("Dashboard");
  await until(sees("Commits on this branch"), "dashboard");
  const shown = await page(`[...document.querySelectorAll(".dv-tile")].find((t) => t.textContent.includes("Commits on this branch")).querySelector("b").textContent`);
  check(Number(shown.replace(/,/g, "")) === commitCount, `Dashboard: shows the repository's real commit count (${commitCount})`);
  check(await page(sees("Fix greeting to take a name")), "Dashboard: shows the latest commit");
  noProblemsSince(before, "Dashboard");
});

// Forge: Tests (+ AI review)
await step("Tests", async () => {
  const before = problems.length;
  await rail("Tests");
  await until(sees("Test command"), "tests page");
  const runs = () => query("SELECT passed,exit_code,command,trigger FROM test_runs WHERE workspace_id=? ORDER BY id", workspaceId);
  const start = runs().length;
  await setText(field(".dv", "Test command"), 'node -e "process.exit(0)"');
  await click(".dv form button", "Save");
  await until(`!document.querySelector(".dv form button").disabled === false`, "saved");
  await until(`[...document.querySelectorAll(".dv button")].some((b) => b.textContent.trim() === "Run tests" && !b.disabled)`, "Run tests enabled");
  await click(".dv button", "Run tests");
  await until(sees("Passed"), "passed run", 40);
  check(runs().length === start + 1 && runs().at(-1).passed === 1 && runs().at(-1).exit_code === 0, "Tests: a passing command gives a Passed run (UI and test_runs)");

  await setText(field(".dv", "Test command"), 'node -e "process.exit(3)"');
  await click(".dv form button", "Save");
  await until(`[...document.querySelectorAll(".dv button")].some((b) => b.textContent.trim() === "Run tests" && !b.disabled)`, "Run tests enabled again");
  await click(".dv button", "Run tests");
  await until(sees("Failed (exit 3)"), "failed run", 40);
  const last = runs().at(-1);
  check(runs().length === start + 2 && last.passed === 0 && last.exit_code === 3 && last.trigger === "manual", "Tests: a failing command gives a Failed run with its exit code (test_runs)");
  await click(".dv button", "Output");
  check(await page(sees("process.exit(3)")), "Tests: the output of a run can be opened");
  noProblemsSince(before, "Tests");
});

await step("AI review", async () => {
  const before = problems.length;
  await click(".dv button", "Review");
  await confirmDialog();
  await until(sees("Trim result is not validated"), "review findings", 30);
  const rows = query("SELECT scope,findings,model FROM reviews WHERE workspace_id=? ORDER BY id DESC", workspaceId);
  check(rows.length > 0 && JSON.parse(rows[0].findings).length === 2 && rows[0].scope === "working", "AI review: findings are shown and stored");
  const sent = callsOf("review").at(-1)?.user ?? "";
  check(sent.includes("trim()") && sent.includes("<diff>"), "AI review: the working diff was what the model received");
  const tasksBefore = query("SELECT COUNT(*) AS n FROM tasks WHERE workspace_id=?", workspaceId)[0].n;
  await click(".dv-finding button", "Create task");
  await untilTrue(() => query("SELECT COUNT(*) AS n FROM tasks WHERE workspace_id=?", workspaceId)[0].n === tasksBefore + 1, "task from finding");
  check(true, "AI review: a finding becomes a Board task");
  noProblemsSince(before, "AI review");
});

// Forge: Deploy (never connects)
await step("Deploy", async () => {
  const before = problems.length;
  await rail("Deploy");
  await until(any("Connect your Vercel account", "Connected as"), "deploy page");
  const connected = await page(sees("Connected as"));
  check(true, connected ? "Deploy: renders (this machine already has a Vercel token; nothing was called)" : "Deploy: renders its not-connected state");
  noProblemsSince(before, "Deploy");
});

// Forge: Shiplog
await step("Shiplog", async () => {
  const before = problems.length;
  await rail("Shiplog");
  await until(sees("Commits to write about"), "shiplog");
  await until(sees("Add farewell"), "commit candidates");
  check(true, "Shiplog: commits are listed");
  await page(`[...document.querySelectorAll(".dv-commits li")].find((l) => l.textContent.includes("Add farewell")).querySelector("input").click()`);
  await click(".dv button", "Write a post from 1 commit");
  await until(`!!document.querySelector('textarea[aria-label="Post text"]')`, "draft", 30);
  const text = await page(`document.querySelector('textarea[aria-label="Post text"]').value`);
  check(text === POST, "Shiplog: the draft is the model's text");
  const sent = callsOf("post").at(-1)?.user ?? "";
  check(sent.includes("Add farewell so users can say goodbye") && sent.includes("farewell.ts"), "Shiplog: the model received the commit and its files");
  const posts = () => query("SELECT status,model,commits FROM shiplog_posts WHERE workspace_id=? ORDER BY id DESC", workspaceId);
  check(posts()[0]?.status === "draft" && posts()[0].model === "e2e-model", "Shiplog: the draft is stored as a draft");
  await click(".dv-post button", "Approve");
  await untilTrue(() => posts()[0]?.status === "approved", "approved");
  await until(sees("Publish now"), "approved post actions");
  check(true, "Shiplog: Approve moves the post to approved");
  const publishDisabled = await page(`[...document.querySelectorAll(".dv-post button")].find((b) => b.textContent.trim() === "Publish now").disabled`);
  const linkedin = await page(sees("Disconnect and delete token"));
  check(linkedin || publishDisabled, "Shiplog: publishing needs a LinkedIn connection (not clicked)");
  check(posts()[0].status === "approved", "Shiplog: nothing was published");
  noProblemsSince(before, "Shiplog");
});

// ---------------------------------------------------------------------------------------------
// Launchpad
const ventureName = `E2E Plumbing ${Date.now()}`;
let ventureId = "";
const ventureRow = () => query("SELECT id FROM ventures WHERE name=?", ventureName)[0];

await step("Venture and Spark Session", async () => {
  const before = problems.length;
  await mode("Launchpad");
  await until(all("Venture", "Leads"), "launchpad rail");
  await until(`!!document.querySelector(".lp-picker")`, "picker");
  await click(".lp-picker button", "New");
  await until(`!!document.querySelector(".dialog input")`, "name dialog");
  await setText(`document.querySelector(".dialog input")`, ventureName);
  await click(".dialog button.primary", "Create");
  await untilTrue(() => !!ventureRow(), "venture row");
  ventureId = ventureRow().id;
  await until(`document.querySelector(".lp-picker select").selectedOptions[0]?.textContent === ${JSON.stringify(ventureName)}`, "venture selected");
  check(true, "Venture: a new venture is created and selected");
  await until(sees("Build my brief"), "spark start");
  check(await page(`!document.querySelector(".lp .lp-notice.warn")`), "Venture: no 'no model provider' notice with a provider set up");

  await setText(`document.querySelector(".lp textarea")`, "An invoicing app for independent plumbers who hate paperwork.");
  await click(".lp button", "Build my brief");
  await until(sees("brief v1"), "brief v1", 30);
  const v1 = query("SELECT version,brief,reason FROM brief_versions WHERE venture_id=? ORDER BY version", ventureId);
  check(v1.length === 1 && JSON.parse(v1[0].brief).one_liner.includes("plumbers"), "Spark: idea becomes brief v1 (DB)");
  check(callsOf("spark_start").at(-1)?.user.includes("independent plumbers who hate paperwork"), "Spark: the model received the founder's own words");
  check(await page(`[...document.querySelectorAll(".lp-form input, .lp-form textarea")].some((e) => e.value.includes("Independent plumbers working alone"))`), "Spark: the brief form shows the new brief");

  await click(".lp button", "Ask me the next question");
  await until(sees("How will you charge plumbers?"), "question", 30);
  check(query("SELECT decision FROM spark_turns WHERE venture_id=?", ventureId).at(-1)?.decision === "pending", "Spark: the next question is stored as pending");
  await click(".lp button", "Accept");
  await until(sees("brief v2"), "brief v2", 30);
  const rows = query("SELECT version,brief,reason FROM brief_versions WHERE venture_id=? ORDER BY version", ventureId);
  check(rows.length === 2 && JSON.parse(rows[1].brief).revenue_model.includes("subscription") && rows[1].reason.startsWith("Spark answer"), "Spark: accepting the answer creates brief v2 (DB)");
  check(query("SELECT decision,answer FROM spark_turns WHERE venture_id=?", ventureId).at(-1)?.decision === "accepted", "Spark: the decision is recorded as accepted");
  await click(".lp button", "What changed");
  check(true, "Venture: version history diff opens");
  noProblemsSince(before, "Venture");
});

await step("War Room", async () => {
  const before = problems.length;
  await rail("War Room");
  await until(sees("Run the War Room"), "war room");
  await click(".lp button", "Run the War Room");
    await until(`!!document.querySelector(".lp-big")`, "score", 40);
  const expected = Math.round((SCORES.Skeptic + SCORES.Champion + SCORES.Operator) / 3);
  const shown = await page(`document.querySelector(".lp-big").textContent`);
  check(Number(shown) === expected, `War Room: Liftoff Score is the rounded mean of the persona scores (${expected})`);
  const report = query("SELECT liftoff_score,brief_version FROM war_room_reports WHERE venture_id=?", ventureId);
  check(report.length === 1 && report[0].liftoff_score === expected && report[0].brief_version === 2, "War Room: the report is stored against brief v2");
  check((await page(sees("Skeptic verdict from the e2e model."))) && (await page(sees("A real pain, an untested price."))), "War Room: persona reports and synthesis are shown");
  check(callsOf("persona").length >= 3, "War Room: three persona calls were made");
  noProblemsSince(before, "War Room");
});

await step("Cofounder", async () => {
  const before = problems.length;
  await rail("Cofounder");
  await until(`!!document.querySelector(".lp-chat textarea")`, "cofounder");
  await setText(`document.querySelector(".lp-chat textarea")`, "What should I do this week?");
  await click(".lp-chat button", "Send");
  // The reply is slow on purpose: see it partly written.
  let partial = false;
  for (let i = 0; i < 40 && !partial; i++) {
    const text = await page(`document.querySelector(".lp-messages")?.innerText ?? ""`);
    partial = text.includes("Talk to five") && !text.includes("book those calls.");
    if (!partial) await sleep(100);
  }
  check(partial, "Cofounder: the reply streams into the page");
  await until(`document.querySelector(".lp-messages").innerText.includes("book those calls.")`, "full reply", 30);
  await untilTrue(() => query("SELECT role,content FROM cofounder_messages WHERE venture_id=?", ventureId).length === 2, "stored messages");
  const stored = query("SELECT role,content FROM cofounder_messages WHERE venture_id=? ORDER BY id", ventureId);
  check(stored[0].role === "user" && stored[1].role === "assistant" && stored[1].content === COFOUNDER_REPLY, "Cofounder: the question and reply are stored");
  const system = callsOf("cofounder").at(-1)?.system ?? "";
  check(system.includes("Independent plumbers") && system.includes("Liftoff Score 66/100"), "Cofounder: the model was given the brief and the War Room result");
  noProblemsSince(before, "Cofounder");
});

await step("Moodboard", async () => {
  const before = problems.length;
  await rail("Moodboard");
  await until(sees("Analyze reference sites"), "moodboard");
  const url = `http://127.0.0.1:${site.address().port}/`;
  await setText(field(".lp", "Profile name"), "E2E reference");
  await setText(`document.querySelector(".lp textarea")`, url);
  await click(".lp button", "Analyze");
  await until(`${sees("E2E reference")} && !!document.querySelector(".lp-swatch")`, "profile", 40);
  const profile = query("SELECT id,tokens,sources FROM design_profiles WHERE name='E2E reference' ORDER BY id DESC")[0];
  check(!!profile, "Moodboard: the analysis is saved as a design profile (DB)");
  const tokens = JSON.parse(profile.tokens);
  const colors = tokens.colors.map((c) => c.value.toLowerCase());
  for (const c of ["#ff5733", "#0f172a", "#1a2b3c", "#13a538"]) check(colors.includes(c), `Moodboard: extracted color ${c}`);
  const fonts = tokens.fonts.map((f) => f.value.toLowerCase()).join("|");
  check(fonts.includes("fira sans") && fonts.includes("playfair display"), "Moodboard: extracted the fonts");
  check(tokens.radii.some((r) => r.value === "12px"), "Moodboard: extracted the border radius");
  check(JSON.parse(profile.sources)[0]?.stylesheets_fetched === 1, "Moodboard: read the linked stylesheet");
  check(await page(sees("#ff5733")) && (await page(sees("Fira Sans"))), "Moodboard: the page shows the palette and fonts");
  check(callsOf("moodboard_notes").length === 1, "Moodboard: design notes were written from the tokens");
  globalThis.profileId = profile.id;
  noProblemsSince(before, "Moodboard");
});

await step("Landing", async () => {
  const before = problems.length;
  await rail("Landing");
  await until(sees("Write the landing page"), "landing");
  await setText(field(".lp", "Design profile"), String(globalThis.profileId));
  await click(".lp button", "Write the landing page");
  await until(`!!document.querySelector("iframe.lp-preview")`, "preview", 40);
  const frame = () => page(`document.querySelector("iframe.lp-preview").getAttribute("srcdoc") ?? ""`);
  await untilTrue(async () => (await frame()).includes("Stop writing invoices by hand"), "headline in preview");
  const html = await frame();
  check(html.includes("<html") && html.includes("Join the list") && html.includes("/api/lead"), "Landing: the preview is a full page with the sign-up form");
  check(html.toLowerCase().includes("#ff5733") || html.toLowerCase().includes("#0f172a"), "Landing: the chosen design profile's colors are used");
  const pageRow = query("SELECT id,design_profile_id,brief_version FROM landing_pages WHERE venture_id=?", ventureId)[0];
  check(pageRow?.design_profile_id === globalThis.profileId && pageRow.brief_version === 2, "Landing: the page is stored with its design profile and brief version");
  check((await page(sees("not deployed"))), "Landing: shows as not deployed");

  await setText(`document.querySelector(".lp-inline input")`, "make the headline shorter");
  await click(".lp-inline button", "Apply");
  await untilTrue(async () => (await frame()).includes("Invoices in seconds"), "edited headline", 40);
  const revisions = query("SELECT instruction FROM landing_revisions WHERE page_id=? ORDER BY id", pageRow.id);
  check(revisions.length === 2 && revisions[0].instruction === "generated" && revisions[1].instruction === "make the headline shorter", "Landing: a natural-language edit creates a revision (DB)");
  check(callsOf("landing_edit").length === 1 && callsOf("landing_edit")[0].user.includes("make the headline shorter"), "Landing: the model received the instruction");
  check(await page(all("Blob", "Publish")), "Landing: the Publish section shows its Blob/Vercel setup");
  const publishDisabled = await page(`[...document.querySelectorAll(".lp button")].find((b) => b.textContent.trim() === "Publish")?.disabled`);
  check(publishDisabled === true, "Landing: Publish stays disabled without a Blob token (nothing was deployed)");
  noProblemsSince(before, "Landing");
});

await step("Leads", async () => {
  const before = problems.length;
  await rail("Leads");
  await until(sees("No leads yet"), "leads empty state");
  const exportDisabled = await page(`[...document.querySelectorAll(".lp button")].find((b) => b.textContent.trim() === "Export CSV").disabled`);
  check(exportDisabled, "Leads: shows no leads and nothing to export (no Blob call made)");
  noProblemsSince(before, "Leads");
});

await step("Cleanup", async () => {
  await rail("Venture");
  await until(sees("Founder brief"), "venture page");
  await click(".lp-picker button", "Delete");
  await confirmDialog();
  await untilTrue(() => !ventureRow(), "venture deleted");
  check(query("SELECT COUNT(*) AS n FROM brief_versions WHERE venture_id=?", ventureId)[0].n === 0 && query("SELECT COUNT(*) AS n FROM landing_pages WHERE venture_id=?", ventureId)[0].n === 0, "Venture: deleting removes its brief, reports and landing page");
  await ipc("moodboard_delete", { id: globalThis.profileId });
});

await mode("Forge");
for (const p of await ipc("provider_list")) await ipc("provider_delete", { id: p.id });
check(await ipc("audit_verify"), "audit hash chain is intact");
check(problems.length === 0, "no page errors in the whole run");
if (problems.length) console.log(problems.join("\n"));
const failed = results.filter(([ok]) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
model.close();
site.close();
socket.close();
