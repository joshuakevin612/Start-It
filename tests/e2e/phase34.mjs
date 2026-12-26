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
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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
  else if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error")
    problems.push("console.error: " + message.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
  // Tauri adds its own script to every frame; the sandboxed website preview refuses it, which is what the sandbox is for.
  else if (message.method === "Log.entryAdded" && message.params.entry.level === "error" && !/^Blocked script execution in 'about:srcdoc'/.test(message.params.entry.text))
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
const mode = async (label) => {
  await until(`!!document.querySelector(".rail-switch input")`, "coding tools");
  await page(`((box) => { if (box.checked !== ${label === "Code"}) box.click(); })(document.querySelector(".rail-switch input"))`);
};
const openIdeas = () => page(`((b) => { if (b.getAttribute("aria-expanded") !== "true") b.click(); })(document.querySelector(".lp-picker .idea-now"))`);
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
const OWN_ANSWER = "Charge a flat five dollars for every invoice that is sent.";
const brief3 = { ...brief2, pricing: OWN_ANSWER };
const REFINED = { colors: [{ value: "#FF8800", count: 1 }], roles: { accent: "#ff8800" }, fonts: [{ value: "Georgia, serif", count: 1 }], radii: [{ value: "2px", count: 1 }] };
const BROKEN = { colors: [{ value: "red", count: 1 }] };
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
    else if (system.includes("You maintain a founder brief")) {
      kind = "spark_merge";
      const asked = body.messages?.filter((m) => m.role !== "system").map((m) => m.content).join("\n") ?? "";
      text = JSON.stringify(asked.includes(OWN_ANSWER) ? brief3 : brief2);
    } else if (system.includes("You adjust a set of design tokens")) {
      kind = "moodboard_refine";
      const asked = body.messages?.filter((m) => m.role !== "system").map((m) => m.content).join("\n") ?? "";
      text = JSON.stringify(asked.includes("break it") ? BROKEN : REFINED);
    }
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
    else if (system.includes("emails for a founder"))
      (kind = "lead_email"), (text = JSON.stringify({ reply_type: "question", subject: "About your question", body: "Hello, thanks for writing back." }));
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
await page(`localStorage.removeItem("startit.codeMode")`);
await send("Page.reload");
await sleep(1500);
await until(`!!document.querySelector(".path-rail button.active")`, "app");
check(await page(`!document.querySelector(".rail-switch") && !document.querySelector("footer") && document.querySelectorAll(".path-rail button[data-state]").length === 5`), "Simple view: five steps in the menu and no coding tools");
await page(`(window.__openAll = () => { window.__more = new MutationObserver(() => document.querySelectorAll("details.more:not([open])").forEach((d) => (d.open = true))); window.__more.observe(document.body, { subtree: true, childList: true }); })()`);
await rail("Settings");
await click(".page label.set-row", "Developer mode");
await until(`!!document.querySelector(".rail-switch")`, "coding tools");
await mode("Code");
await rail("Files");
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
  `[...document.querySelectorAll(".board .card")].find((c) => c.textContent.includes(${JSON.stringify(title)}))`;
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

/** Add a task through the form, as a person would. "" gives it to any AI helper. */
const addTask = async (title, who) => {
  await until(`!!document.querySelector(".page-tools button")`, "to-do page");
  await click(".page-tools button", "Add a task");
  await until(`!!document.querySelector(".task-form")`, "task form");
  await setText(field(".task-form", "What needs doing"), title);
  await setText(field(".task-form", "Who does it"), who);
  await click(".task-form button", "Add task");
};

await step("Board", async () => {
  const before = problems.length;
  await rail("To-do");
  await addTask(taskTitle, "user");
  await until(sees(taskTitle), "new card");
  check(taskRow(taskTitle)?.assignee === "user" && taskRow(taskTitle)?.status === "todo", "Board: task for the user is created in To do (DB)");
  await clickCard(taskTitle, "Start");
  await untilTrue(() => taskRow(taskTitle)?.status === "doing", "doing in DB");
  await until(`${article(taskTitle)}?.closest(".board-col").getAttribute("aria-label").startsWith("Doing")`, "card in Doing column");
  check(true, "Board: user task moves To do -> Doing in the UI and DB");
  await clickCard(taskTitle, "Mark as done");
  await untilTrue(() => taskRow(taskTitle)?.status === "done", "done in DB");
  await until(`${article(taskTitle)}?.closest(".board-col").getAttribute("aria-label").startsWith("Done")`, "card in Done column");
  check(true, "Board: user task moves Doing -> Done in the UI and DB");

  // A task assigned to an agent has no move buttons and the backend refuses a move.
  await addTask(agentTitle, "");
  await until(sees(agentTitle), "agent card");
  await ipc("board_edit", { workspaceId, id: taskRow(agentTitle).id, change: { title: agentTitle, detail: "", assignee: "worker", priority: 2 } });
  await until(`${article(agentTitle)}?.textContent.includes("Worker")`, "task given to a named helper");
  const buttons = await page(`[...${article(agentTitle)}.querySelectorAll("button")].map((b) => b.textContent.trim())`);
  check(!buttons.some((b) => /^(Start|Mark as done|Move to)/.test(b)), "Board: agent task offers no move buttons");
  const agentTask = taskRow(agentTitle);
  const refusal = await ipcError("board_move", { workspaceId, id: agentTask.id, to: "done" });
  check(refusal.includes("assigned to worker"), "Board: backend refuses to move an agent task");
  check(taskRow(agentTitle).status === "todo", "Board: refused move leaves the agent task unchanged (DB)");

  // The error is shown to the user: reassign a user task behind the page's back, then click its stale button.
  const staleTitle = `Stale ${Date.now()}`;
  await addTask(staleTitle, "user");
  await until(sees(staleTitle), "stale card");
  const id = taskRow(staleTitle).id;
  await ipc("board_edit", { workspaceId, id, change: { title: staleTitle, detail: "", assignee: "worker", priority: 2 } });
  await clickCard(staleTitle, "Start");
  await until(`!!document.querySelector(".error[role=alert]")`, "error banner", 5);
  const message = await page(`document.querySelector(".error[role=alert] span").textContent`);
  check(message.includes("assigned to worker"), "Board: the refusal is shown to the user");
  await click(".error button", "Close this message");
  check(taskRow(staleTitle).status === "todo", "Board: stale move did not change the task");
  const audit = query("SELECT action,outcome FROM audit_events WHERE action IN ('kanban.move','kanban.create') ORDER BY id DESC LIMIT 12");
  check(audit.some((a) => a.action === "kanban.move" && a.outcome === "ok") && audit.some((a) => a.action === "kanban.move" && a.outcome !== "ok"), "Board: moves and refusals are audited");
  noProblemsSince(before, "Board");
});

// Real HTML5 drag events on the actual card and column elements, with one DataTransfer shared between them.
const dragCard = (title, column, { end = false } = {}) =>
  page(`(async () => {
    const card = ${article(title)};
    const col = [...document.querySelectorAll(".board-col")].find((c) => c.getAttribute("aria-label").startsWith(${JSON.stringify(column)}));
    if (!card || !col) throw new Error("no card or column");
    const wait = () => new Promise((r) => setTimeout(r, 120));
    const dataTransfer = new DataTransfer();
    const fire = (el, type) => {
      const e = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer });
      el.dispatchEvent(e);
      return e.defaultPrevented;
    };
    fire(card, "dragstart");
    await wait();
    const accepts = fire(col, "dragover");
    await wait();
    const dropped = fire(col, "drop");
    await wait();
    if (${end}) fire(card, "dragend");
    return { accepts, dropped, data: dataTransfer.getData("text/plain"), draggable: card.draggable };
  })()`);
const columnOf = (title) => page(`${article(title)}?.closest(".board-col").getAttribute("aria-label").split(",")[0]`);

await step("Board drag and drop", async () => {
  const before = problems.length;
  await rail("To-do");
  const dragTitle = `Drag me ${Date.now()}`;
  await addTask(dragTitle, "user");
  await until(sees(dragTitle), "drag card");
  const id = taskRow(dragTitle).id;

  let r = await dragCard(dragTitle, "Doing");
  check(r.accepts && r.dropped && r.data === String(id) && r.draggable, "Board drag: the user card is draggable, carries its id, and the Doing column accepts the drop");
  await untilTrue(() => taskRow(dragTitle).status === "doing", "dragged to doing (DB)");
  await until(`${article(dragTitle)}?.closest(".board-col").getAttribute("aria-label").startsWith("Doing")`, "card shown in Doing");
  check(true, "Board drag: dropping on Doing moves the task To do -> Doing (DB and UI)");

  r = await dragCard(dragTitle, "Done");
  await untilTrue(() => taskRow(dragTitle).status === "done", "dragged to done (DB)");
  await until(`${article(dragTitle)}?.closest(".board-col").getAttribute("aria-label").startsWith("Done")`, "card shown in Done");
  check((await columnOf(dragTitle)) === "Done", "Board drag: dropping on Done moves the task to Done (DB and UI)");

  r = await dragCard(dragTitle, "To do");
  await untilTrue(() => taskRow(dragTitle).status === "todo", "dragged back to todo (DB)");
  await until(`${article(dragTitle)}?.closest(".board-col").getAttribute("aria-label").startsWith("To do")`, "card shown in To do");
  check((await columnOf(dragTitle)) === "To do", "Board drag: a finished task can be dragged back to To do");

  // A column a user task may not enter refuses the drop.
  r = await dragCard(dragTitle, "Being checked", { end: true });
  await sleep(600);
  check(!r.accepts && taskRow(dragTitle).status === "todo", "Board drag: Verifying does not accept a user task (no drop target, DB unchanged)");

  // An agent-assigned card is not draggable and does not move even if events are forced onto it.
  const forced = await dragCard(agentTitle, "Doing", { end: true });
  await sleep(800);
  check(forced.draggable === false, "Board drag: an agent task card is not draggable");
  check(!forced.accepts && taskRow(agentTitle).status === "todo" && (await columnOf(agentTitle)) === "To do", "Board drag: forcing drag events onto an agent card moves nothing (DB and UI)");
  const dragAudit = query("SELECT outcome FROM audit_events WHERE action='kanban.move' AND target LIKE ? ORDER BY id", `#${id} to %`);
  check(dragAudit.slice(-3).every((a) => a.outcome === "ok") && dragAudit.length >= 3, "Board drag: each of the three real moves was audited");
  noProblemsSince(before, "Board drag and drop");
});

// Forge: Dashboard
await step("Dashboard", async () => {
  const before = problems.length;
  await rail("Progress");
  await until(sees("versions saved"), "dashboard");
  const shown = await page(`[...document.querySelectorAll(".stats > *")].find((t) => t.textContent.includes("versions saved")).querySelector("span").textContent`);
  check(Number(shown.replace(/,/g, "")) === commitCount, `Dashboard: shows the repository's real commit count (${commitCount})`);
  check(await page(sees("Fix greeting to take a name")), "Dashboard: shows the latest commit");
  noProblemsSince(before, "Dashboard");
});

// Forge: Tests (+ AI review)
await step("Tests", async () => {
  const before = problems.length;
  await rail("Checks");
  await until(sees("Command that checks your project"), "checks page");
  const runs = () => query("SELECT passed,exit_code,command,trigger FROM test_runs WHERE workspace_id=? ORDER BY id", workspaceId);
  const start = runs().length;
  await setText(field(".check-now", "Command that checks your project"), 'node -e "process.exit(0)"');
  await click(".check-now form button", "Save");
  await until(`[...document.querySelectorAll(".check-now button")].some((b) => b.textContent.trim() === "Check now" && !b.disabled)`, "Run tests enabled");
  await click(".check-now button", "Check now");
  await until(sees("It works"), "passed run", 40);
  check(runs().length === start + 1 && runs().at(-1).passed === 1 && runs().at(-1).exit_code === 0, "Tests: a passing command gives a Passed run (UI and test_runs)");

  await setText(field(".check-now", "Command that checks your project"), `node -e "console.log('two pages are broken');process.exit(3)"`);
  await click(".check-now form button", "Save");
  await until(`[...document.querySelectorAll(".check-now button")].some((b) => b.textContent.trim() === "Check now" && !b.disabled)`, "Run tests enabled again");
  await click(".check-now button", "Check now");
  await until(sees("Something is broken"), "failed run", 40);
  const last = runs().at(-1);
  check(runs().length === start + 2 && last.passed === 0 && last.exit_code === 3 && last.trigger === "manual", "Tests: a failing command gives a Failed run with its exit code (test_runs)");
  await click(".fold summary", "Found a problem");
  check(await page(sees("two pages are broken")), "Tests: the output of a run can be opened");
  noProblemsSince(before, "Tests");
});

await step("AI review", async () => {
  const before = problems.length;
  await click('.page [role="tab"]', "Ask the AI");
  await click(".page button", "Look for mistakes");
  await confirmDialog();
  await until(sees("Trim result is not validated"), "review findings", 30);
  const rows = query("SELECT scope,findings,model FROM reviews WHERE workspace_id=? ORDER BY id DESC", workspaceId);
  check(rows.length > 0 && JSON.parse(rows[0].findings).length === 2 && rows[0].scope === "working", "AI review: findings are shown and stored");
  const sent = callsOf("review").at(-1)?.user ?? "";
  check(sent.includes("trim()") && sent.includes("<diff>"), "AI review: the working diff was what the model received");
  const tasksBefore = query("SELECT COUNT(*) AS n FROM tasks WHERE workspace_id=?", workspaceId)[0].n;
  await click(".ai-review summary", "Trim result");
  await click(".ai-review button", "Add to my to-do list");
  await untilTrue(() => query("SELECT COUNT(*) AS n FROM tasks WHERE workspace_id=?", workspaceId)[0].n === tasksBefore + 1, "task from finding");
  check(true, "AI review: a finding becomes a Board task");
  noProblemsSince(before, "AI review");
});

// Forge: Deploy (never connects)
await step("Deploy", async () => {
  const before = problems.length;
  await rail("Websites");
  await until(`${sees("Connect Vercel to see your websites")} || (!!document.querySelector('nav[aria-label="Your websites"]') || ${sees("No websites yet")})`, "websites page", 40);
  const connected = !(await page(sees("Connect Vercel to see your websites")));
  check(true, connected ? "Deploy: renders (this machine already has a Vercel key; websites were only read)" : "Deploy: renders its not-connected state");
  noProblemsSince(before, "Deploy");
});

// Forge: Shiplog
await step("Shiplog", async () => {
  const before = problems.length;
  await rail("Posts");
  await until(sees("What is it about?"), "posts page");
  await until(sees("Add farewell"), "commit candidates");
  check(true, "Shiplog: commits are listed");
  await page(`[...document.querySelectorAll("label.pick")].find((l) => l.textContent.includes("Add farewell")).querySelector("input").click()`);
  await click(".pick-do button", "Write a post");
  await until(`!!document.querySelector('textarea[aria-label="Post text"]')`, "draft", 30);
  const text = await page(`document.querySelector('textarea[aria-label="Post text"]').value`);
  check(text === POST, "Shiplog: the draft is the model's text");
  const sent = callsOf("post").at(-1)?.user ?? "";
  check(sent.includes("Add farewell so users can say goodbye") && sent.includes("farewell.ts"), "Shiplog: the model received the commit and its files");
  const posts = () => query("SELECT status,model,commits FROM shiplog_posts WHERE workspace_id=? ORDER BY id DESC", workspaceId);
  check(posts()[0]?.status === "draft" && posts()[0].model === "e2e-model", "Shiplog: the draft is stored as a draft");
  // Posting asks first. Saying no leaves the draft alone; without LinkedIn there is only "Copy text".
  await until(`[...document.querySelectorAll(".post button")].some((b) => b.textContent.trim() === "Copy text")`, "post buttons");
  const postButton = await page(`[...document.querySelectorAll(".post button")].some((b) => b.textContent.trim() === "Post on LinkedIn")`);
  const linkedin = (await ipc("shiplog_state", { workspaceId })).linkedin_connected;
  check(postButton === linkedin, "Shiplog: posting is only offered with a LinkedIn connection");
  if (postButton) {
    await click(".post button", "Post on LinkedIn");
    await until(`!!document.querySelector(".dialog")`, "posting asks first");
    await click(".dialog button", "Cancel");
  }
  check(posts()[0].status === "draft", "Shiplog: nothing is approved or published without a yes");
  // Only asked where no LinkedIn account could receive it.
  if (!linkedin) {
    const refused = await ipcError("shiplog_publish", { workspaceId, id: query("SELECT id FROM shiplog_posts WHERE workspace_id=? ORDER BY id DESC", workspaceId)[0].id });
    check(!!refused && posts()[0].status === "draft", "Shiplog: the backend refuses to publish a post nobody approved");
  }
  await ipc("shiplog_approve", { workspaceId, id: query("SELECT id FROM shiplog_posts WHERE workspace_id=? ORDER BY id DESC", workspaceId)[0].id });
  check(posts()[0].status === "approved", "Shiplog: the owner's yes moves the post to approved");
  noProblemsSince(before, "Shiplog");
});

// Forge: a scheduled Shiplog post with no LinkedIn connection. Never connects and never calls LinkedIn.
await step("Shiplog schedule", async () => {
  const before = problems.length;
  const state = await ipc("shiplog_state", { workspaceId });
  if (state.linkedin_connected) {
    console.log("SKIP Shiplog schedule: this machine has a LinkedIn token saved; not scheduling anything that could post");
    return;
  }
  await rail("Posts");
  await until(`!!document.querySelector(".post textarea")`, "approved post");
  const post = () => query("SELECT id,status,scheduled_at,error,published_at,external_url FROM shiplog_posts WHERE workspace_id=? ORDER BY id DESC", workspaceId)[0];
  const id = post().id;
  check(post().status === "approved", "Shiplog schedule: starts from an approved post");
  // Without a connection the page itself will not schedule: the button is off.
  const off = await page(`![...document.querySelectorAll(".post button")].some((b) => /^Post (later|it then)/.test(b.textContent.trim()))`);
  check(off === true, "Shiplog schedule: posting later is not offered while LinkedIn is not connected");
  // What the button calls, as a post scheduled earlier would be if the token expired afterwards.
  const at = Date.now() + 20_000;
  await ipc("shiplog_schedule", { workspaceId, id, at });
  check(post().status === "approved" && post().scheduled_at === at, "Shiplog schedule: the post is stored as approved with its time (DB)");
  await until(`${sees("Goes out on")} && [...document.querySelectorAll(".post button")].some((b) => b.textContent.trim() === "Don’t post it")`, "scheduled in the UI", 10);
  check(true, "Shiplog schedule: the page shows the schedule");
  await untilTrue(() => post().status !== "approved", "the scheduler to act", 45);
  const done = post();
  check(done.status === "failed" && done.scheduled_at === null, "Shiplog schedule: the scheduler marks the due post failed and clears its time (DB)");
  check(/linkedin token on the keys page/i.test(done.error), `Shiplog schedule: the error says to connect LinkedIn ("${done.error}")`);
  check(!done.published_at && !done.external_url, "Shiplog schedule: nothing was published");
  await until(`!!document.querySelector(".post .warn") && /LinkedIn/.test(document.querySelector(".post .warn").innerText)`, "failure in the UI", 12);
  check(true, "Shiplog schedule: the page says what went wrong");
  const audit = query("SELECT outcome FROM audit_events WHERE action='shiplog.publish' AND target=? ORDER BY id", `post #${id} (scheduled)`);
  // Post ids can be reused after a delete, so only the newest record is this run's.
  check(audit.length >= 1 && audit.at(-1).outcome !== "ok", "Shiplog schedule: the failed attempt is audited");
  await click(".post button", "Delete");
  await untilTrue(() => !post(), "failed post deleted");
  noProblemsSince(before, "Shiplog schedule");
});

// Forge: tests run on their own after a new commit.
await step("Test auto-run", async () => {
  const before = problems.length;
  await rail("Checks");
  await until(`!!document.querySelector(".check-now")`, "checks page");
  const key = `tests.auto:${workspaceId}`;
  const setting = () => query("SELECT value FROM settings WHERE key=?", key)[0]?.value;
  const runs = () => query("SELECT id,trigger,head,passed FROM test_runs WHERE workspace_id=? ORDER BY id", workspaceId);
  const idle = `[...document.querySelectorAll(".check-now button")].some((b) => b.textContent.trim() === "Check now" && !b.disabled)`;
  await setText(field(".check-now", "Command that checks your project"), 'node -e "process.exit(0)"');
  await click(".check-now form button", "Save");
  await until(idle, "Run tests enabled");
  const box = `[...document.querySelectorAll(".check-now label")].find((l) => l.textContent.includes("Check each time I save a version")).querySelector("input")`;
  if (await page(`${box}.checked`)) await page(`${box}.click()`);
  await untilTrue(() => setting() !== "1", "auto off");
  const autoBefore = runs().filter((r) => r.trigger === "commit").length;
  await page(`${box}.click()`);
  await untilTrue(() => setting() === "1", "auto on (DB)");
  await until(`${box}.checked`, "auto-run on");
  check(await page(`${box}.checked`), "Test auto-run: the box is on in the UI and stored (DB)");
  await sleep(7000);
  check(runs().filter((r) => r.trigger === "commit").length === autoBefore, "Test auto-run: existing commits are not tested when auto-run is turned on");

  writeFileSync(join(repo, "auto.txt"), `auto ${Date.now()}\n`);
  git("add", "auto.txt");
  git("commit", "-q", "-m", "Add a file that should trigger a test run");
  const head = git("rev-parse", "HEAD").trim();
  await untilTrue(() => runs().some((r) => r.trigger === "commit" && r.head === head), "a commit-triggered run for the new HEAD", 40);
  const run = runs().find((r) => r.trigger === "commit" && r.head === head);
  check(run.passed === 1, "Test auto-run: a run with trigger 'commit' exists for the new HEAD and passed (test_runs)");
  // Results start folded, and the new one arrives with the page's next refresh.
  await until(`(document.querySelectorAll(".fold").forEach((d) => (d.open = true)), ${sees("because you saved a version")})`, "run listed");
  await sleep(14000);
  check(runs().filter((r) => r.head === head).length === 1, "Test auto-run: no second run happens for the same HEAD");
  await page(`${box}.click()`);
  await untilTrue(() => setting() === "0", "auto off again");
  check(true, "Test auto-run: turned off again from the UI (DB)");
  noProblemsSince(before, "Test auto-run");
});

// ---------------------------------------------------------------------------------------------
// Launchpad
const ventureName = `E2E Plumbing ${Date.now()}`;
let ventureId = "";
const ventureRow = () => query("SELECT id FROM ventures WHERE name=?", ventureName)[0];

await step("Venture and Spark Session", async () => {
  const before = problems.length;
  await mode("Business");
  await until(`document.querySelectorAll(".path-rail button[data-state]").length === 5`, "path menu");
  await rail("Idea");
  await until(`!!document.querySelector(".lp-picker")`, "picker");
  await openIdeas();
  await click(".lp-picker .menu button", "New");
  await until(`!!document.querySelector(".dialog input")`, "name dialog");
  await setText(`document.querySelector(".dialog input")`, ventureName);
  await click(".dialog button.primary", "Save");
  await untilTrue(() => !!ventureRow(), "venture row");
  ventureId = ventureRow().id;
  await until(`localStorage.getItem("startit.launchpad.venture") === ${JSON.stringify(ventureId)}`, "venture selected");
  check(true, "Venture: a new venture is created and selected");
  await until(sees("Write it up"), "spark start");
  check(await page(`!document.querySelector(".lp .lp-notice.warn")`), "Venture: no 'no model provider' notice with a provider set up");

  await setText(`document.querySelector(".lp textarea")`, "An invoicing app for independent plumbers who hate paperwork.");
  await click(".lp button", "Write it up");
  await until(sees("Version 1"), "brief v1", 30);
  const v1 = query("SELECT version,brief,reason FROM brief_versions WHERE venture_id=? ORDER BY version", ventureId);
  check(v1.length === 1 && JSON.parse(v1[0].brief).one_liner.includes("plumbers"), "Spark: idea becomes brief v1 (DB)");
  check(callsOf("spark_start").at(-1)?.user.includes("independent plumbers who hate paperwork"), "Spark: the model received the founder's own words");
  check(await page(`[...document.querySelectorAll(".lp-form input, .lp-form textarea")].some((e) => e.value.includes("Independent plumbers working alone"))`), "Spark: the brief form shows the new brief");

  await click(".lp button", "Ask me a question");
  await until(sees("How will you charge plumbers?"), "question", 30);
  check(query("SELECT decision FROM spark_turns WHERE venture_id=?", ventureId).at(-1)?.decision === "pending", "Spark: the next question is stored as pending");
  await click(".lp button", "Accept");
  await until(sees("Version 2"), "brief v2", 30);
  const rows = query("SELECT version,brief,reason FROM brief_versions WHERE venture_id=? ORDER BY version", ventureId);
  check(rows.length === 2 && JSON.parse(rows[1].brief).revenue_model.includes("subscription") && rows[1].reason.startsWith("Spark answer"), "Spark: accepting the answer creates brief v2 (DB)");
  check(query("SELECT decision,answer FROM spark_turns WHERE venture_id=?", ventureId).at(-1)?.decision === "accepted", "Spark: the decision is recorded as accepted");
  await click(".lp button", "Show what changed");
  check(true, "Venture: version history diff opens");
  noProblemsSince(before, "Venture");
});

await step("War Room", async () => {
  const before = problems.length;
  await rail("Review");
    await click(".lp button", "Review my idea");
    await until(`!!document.querySelector(".lp-big")`, "score", 40);
  const expected = Math.round((SCORES.Skeptic + SCORES.Champion + SCORES.Operator) / 3);
  await until(`Number(document.querySelector(".lp-big").textContent) === ${expected}`, "score to finish counting", 5).catch(() => {});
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
  await rail("Advice");
  await until(`!!document.querySelector(".lp-chat textarea")`, "cofounder");
  await setText(`document.querySelector(".lp-chat textarea")`, "What should I do this week?");
  await click(".lp-chat .composer button.primary", "");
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
  await rail("Design");
  await until(sees("Sites you like"), "moodboard");
  const url = `http://127.0.0.1:${site.address().port}/`;
  await setText(field(".lp", "Name for this design"), "E2E reference");
  await setText(`document.querySelector(".lp textarea")`, url);
  await click(".lp button", "Read these websites");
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
  await rail("Website");
  await until(`[...document.querySelectorAll(".lp button")].some((b) => b.textContent.trim() === "Write my website")`, "landing");
  await setText(field(".lp", "Design"), String(globalThis.profileId));
  await click(".lp button", "Write my website");
  await until(`!!document.querySelector("iframe.lp-preview")`, "preview", 40);
  const frame = () => page(`document.querySelector("iframe.lp-preview").getAttribute("srcdoc") ?? ""`);
  await untilTrue(async () => (await frame()).includes("Stop writing invoices by hand"), "headline in preview");
  const html = await frame();
  check(html.includes("<html") && html.includes("Join the list") && html.includes("/api/lead"), "Landing: the preview is a full page with the sign-up form");
  check(!/<script(?![^>]*ld\+json)/i.test(html) && (await page(`document.querySelector("iframe.lp-preview").getAttribute("sandbox") === ""`)), "Landing: the preview is locked down and carries no script to run");
  check(html.toLowerCase().includes("#ff5733") || html.toLowerCase().includes("#0f172a"), "Landing: the chosen design profile's colors are used");
  const pageRow = query("SELECT id,design_profile_id,brief_version FROM landing_pages WHERE venture_id=?", ventureId)[0];
  check(pageRow?.design_profile_id === globalThis.profileId && pageRow.brief_version === 2, "Landing: the page is stored with its design profile and brief version");
  check((await page(sees("Not published"))), "Landing: shows as not deployed");

  await setText(`document.querySelector(".lp-inline input")`, "make the headline shorter");
  await click(".lp-inline button", "Change it");
  await untilTrue(async () => (await frame()).includes("Invoices in seconds"), "edited headline", 40);
  const revisions = query("SELECT instruction FROM landing_revisions WHERE page_id=? ORDER BY id", pageRow.id);
  check(revisions.length === 2 && revisions[0].instruction === "generated" && revisions[1].instruction === "make the headline shorter", "Landing: a natural-language edit creates a revision (DB)");
  check(callsOf("landing_edit").length === 1 && callsOf("landing_edit")[0].user.includes("make the headline shorter"), "Landing: the model received the instruction");
  check(await page(any("makes a private place for sign-ups", "Connect Vercel")), "Landing: the Publish section says what it needs or sets up");
  const publishDisabled = await page(`[...document.querySelectorAll(".lp button")].find((b) => b.textContent.trim() === "Publish")?.disabled`);
  const vercelConnected = !(await page(sees("Connect Vercel")));
  check(publishDisabled === !vercelConnected, "Landing: Publish is enabled exactly when Vercel is connected (nothing was deployed)");
  noProblemsSince(before, "Landing");
});

await step("Leads", async () => {
  const before = problems.length;
  await rail("People");
  await until(sees("Nobody here yet"), "leads empty state");
  const exportDisabled = await page(`[...document.querySelectorAll(".lp button")].find((b) => b.textContent.trim() === "Save as spreadsheet").disabled`);
  check(exportDisabled, "Leads: shows no leads and nothing to export (no Blob call made)");
  await click(".lp button", "Add a person");
  await setText(field(".lead-form", "Email"), "Pat@Example.com");
  await setText(field(".lead-form", "Name"), "Pat Plumber");
  await click(".lead-form button", "Save");
  await until(sees("History"), "lead panel");
  await setText(field(".lead-form", "Where do things stand?"), "contacted");
  await until(`!!document.querySelector('.people-list .stage[data-stage="contacted"]')`, "stage in the list");
  await setText(field(".person", "If they replied"), "How much is it?");
  await click(".lp button", "Draft an email");
  await until(all("About your question", "a question"), "email draft", 30);
  const lead = query("SELECT id,email,source,stage FROM leads WHERE email='pat@example.com'")[0];
  check(lead && lead.source === "manual" && lead.stage === "contacted", "Leads: a person added by hand is stored with their stage (DB)");
  const kinds = query("SELECT kind FROM lead_events WHERE lead_id=? ORDER BY id", lead.id).map((e) => e.kind).join(",");
  check(kinds === "added,stage,draft", `Leads: history records added, stage and draft (${kinds})`);
  check(callsOf("lead_email")[0]?.user.includes("How much is it?"), "Leads: the model received their reply");
  await setText(field(".lead-form", "Remind me"), "2020-01-02");
  await untilTrue(() => query("SELECT follow_up FROM leads WHERE id=?", lead.id)[0].follow_up > 0, "reminder saved");
  await rail("Home");
  await until(all("Waiting for you", "1 person to follow up with today"), "waiting list");
  check(true, "Home: a due follow-up shows under Waiting for you");
  await rail("People");
  await until(sees(lead.email), "back on people");
  await click(".people-list tr button", "");
  await click(".lp button", "Delete this person");
  await confirmDialog();
  await until(sees("Nobody here yet"), "lead deleted");
  check(query("SELECT COUNT(*) AS n FROM lead_events WHERE lead_id=?", lead.id)[0].n === 0, "Leads: deleting a person removes their history (DB)");
  noProblemsSince(before, "Leads");
});

await step("Testimonials", async () => {
  const before = problems.length;
  await rail("Customer quotes");
  await until(sees("No quotes yet"), "testimonials empty state");
  await setText(field(".lead-form", "Their words"), "Saved me hours <b>every week</b>");
  await setText(field(".lead-form", "Their name"), "Sam Pipe");
  await click(".lead-form label.check", "They said");
  await click(".lead-form button", "Save");
  await until(sees("Not decided yet"), "pending testimonial");
  const row = query("SELECT status,venture_id FROM testimonials WHERE name='Sam Pipe'")[0];
  const pageRow = query("SELECT id FROM landing_pages WHERE venture_id=?", row.venture_id)[0];
  const html = () => ipc("landing_preview", { pageId: pageRow.id });
  check(row.status === "pending" && !(await html()).includes("Sam Pipe"), "Testimonials: a new one waits and is not on the page");
  await click(".testimonial button", "Show on my website");
  await until(`!!document.querySelector('.testimonial[data-status="approved"]')`, "approved");
  const shown = await html();
  check(shown.includes("Sam Pipe") && shown.includes("&lt;b&gt;every week"), "Testimonials: the approved one is on the page, escaped");
  await click(".testimonial button", "Delete");
  await confirmDialog();
  await until(sees("No quotes yet"), "testimonial deleted");
  check(!(await html()).includes("Sam Pipe"), "Testimonials: deleting takes it off the page");
  noProblemsSince(before, "Testimonials");
});

await step("Moodboard refine", async () => {
  const before = problems.length;
  // Profiles with this name from an interrupted earlier run would be ambiguous in the list.
  for (const p of await ipc("moodboard_profiles")) if (p.name === "E2E reference" && p.id !== globalThis.profileId) await ipc("moodboard_delete", { id: p.id });
  await rail("Design");
  await until(`!!document.querySelector(".lp-chips button.lp-chip")`, "profile list");
  await click(".lp-chips button.lp-chip", "E2E reference");
  await until(`!!document.querySelector(".look-detail")`, "look detail");
  const profile = () => query("SELECT tokens,updated_at FROM design_profiles WHERE id=?", globalThis.profileId)[0];
  const original = profile();
  const refineCalls = callsOf("moodboard_refine").length;

  await setText(`document.querySelector(".lp-inline input")`, "warmer colors and rounder corners");
  await click(".lp-inline button", "Adjust");
  await untilTrue(() => profile().tokens !== original.tokens, "refined tokens saved", 30);
  const saved = JSON.parse(profile().tokens);
  check(saved.colors[0].value === "#ff8800" && saved.fonts[0].value === "Georgia, serif" && saved.radii[0].value === "2px", "Moodboard refine: valid tokens from the model are saved (colors are normalised to lowercase hex)");
  check(profile().updated_at > original.updated_at, "Moodboard refine: the profile's update time moves");
  await until(`${sees("Design updated")} && document.body.innerText.toLowerCase().includes("#ff8800") && ${sees("Georgia")}`, "refined tokens shown");
  check(true, "Moodboard refine: the new colors and fonts are visible on the page");
  check(callsOf("moodboard_refine").length === refineCalls + 1 && callsOf("moodboard_refine").at(-1).user.includes("warmer colors and rounder corners") && callsOf("moodboard_refine").at(-1).user.includes("#ff5733"), "Moodboard refine: the model received the instruction and the current tokens");
  check(await page(`document.querySelector(".lp-inline input").value === ""`), "Moodboard refine: the instruction box is cleared after success");

  const good = profile();
  await setText(`document.querySelector(".lp-inline input")`, "break it");
  await click(".lp-inline button", "Adjust");
  await until(`!!document.querySelector(".error[role=alert]")`, "error banner", 30);
  const message = await page(`document.querySelector(".error[role=alert] span").textContent`);
  check(message.length > 10, `Moodboard refine: an invalid color is refused with an error ("${message.slice(0, 90)}")`);
  await click(".error button", "Close this message");
  const after = profile();
  check(after.tokens === good.tokens && after.updated_at === good.updated_at, "Moodboard refine: the invalid refinement leaves the profile unchanged (DB)");
  check(await page(`document.body.innerText.toLowerCase().includes("#ff8800")`), "Moodboard refine: the page still shows the last valid tokens");
  check(query("SELECT outcome FROM audit_events WHERE action='moodboard.refine' ORDER BY id DESC LIMIT 2").map((a) => a.outcome === "ok").join() === "false,true", "Moodboard refine: both attempts are audited, the second as a failure");
  noProblemsSince(before, "Moodboard refine");
});

await step("Spark modify and reject", async () => {
  const before = problems.length;
  await rail("Idea");
  await until(sees("Fill the gaps"), "idea page");
  const versions = () => query("SELECT version,brief,reason FROM brief_versions WHERE venture_id=? ORDER BY version", ventureId);
  const turns = () => query("SELECT id,topic,decision,answer FROM spark_turns WHERE venture_id=? ORDER BY id", ventureId);
  const start = versions().length;
  await click(".lp button", "Ask me a question");
  await until(sees("How will you charge plumbers?"), "question", 30);
  await click(".lp button", "Change it");
  await until(`!!document.querySelector('.lp textarea[placeholder="Write your own answer"]')`, "answer box");
  await setText(`document.querySelector('.lp textarea[placeholder="Write your own answer"]')`, OWN_ANSWER);
  await click(".lp button", "Save my answer");
  await untilTrue(() => versions().length === start + 1, "a new brief version", 30);
  const v = versions().at(-1);
  check(v.version === start + 1 && v.reason === "Spark answer: revenue (edited by you)", `Spark modify: the new brief version's reason names the topic and says it was edited (${v.reason})`);
  check(JSON.parse(v.brief).pricing === OWN_ANSWER, "Spark modify: the founder's own text reached the brief (through the merge)");
  check(callsOf("spark_merge").at(-1).user.includes(OWN_ANSWER) && !callsOf("spark_merge").at(-1).user.includes("Possibly a flat monthly"), "Spark modify: the model merged the founder's text, not its own suggestion");
  const modified = turns().at(-1);
  check(modified.decision === "modified" && modified.answer === OWN_ANSWER, "Spark modify: the turn is recorded as modified with the founder's text");
  await until(`${sees("Version " + (start + 1))} && ${sees("→ Your answer: " + OWN_ANSWER)}`, "decision shown");
  check(true, "Spark modify: the page shows the new brief version and the decision");

  const mergesBefore = callsOf("spark_merge").length;
  const turnsBefore = turns().length;
  await click(".lp button", "Ask me a question");
  await until(`${sees("How will you charge plumbers?")} && [...document.querySelectorAll(".lp button")].some((b) => b.textContent.trim() === "Skip")`, "second question", 30);
  await untilTrue(() => turns().length === turnsBefore + 1 && turns().at(-1).decision === "pending", "pending turn");
  const latest = versions().at(-1);
  await click(".lp button", "Skip");
  await untilTrue(() => turns().at(-1).decision === "rejected", "rejected turn", 15);
  check(turns().at(-1).answer === null, "Spark reject: the turn is recorded as rejected with no answer");
  check(versions().length === start + 1 && versions().at(-1).brief === latest.brief, "Spark reject: the brief version is unchanged");
  check(callsOf("spark_merge").length === mergesBefore, "Spark reject: no merge call was made");
  await until(`${sees("→ Skipped")} && ${sees("Version " + (start + 1))} && ![...document.querySelectorAll(".lp button")].some((b) => b.textContent.trim() === "Skip")`, "reject shown");
  check(true, "Spark reject: the page shows the question as rejected and the brief still at the same version");
  noProblemsSince(before, "Spark modify and reject");
});

await step("Keys page", async () => {
  const before = problems.length;
  // The other pages send people to the Keys page: Landing (Publish), Deploy and Shiplog.
  await mode("Business");
  await rail("Website");
  await until(`!!document.querySelector(".publish button.primary")`, "publish section");
  // The link only shows when Vercel is not connected; Blob storage is created by StartIt when publishing.
  if (await page(sees("Connect Vercel"))) {
    await click(".publish button", "Connect Vercel");
    await until(all("Get a Vercel token"), "keys page from Website");
    check(true, "Keys: the Website page's 'Connect Vercel' opens the Keys page");
  } else {
    check(await page(any("makes a private place for sign-ups", "Publish changes")), "Website: Publish says StartIt sets up the sign-up storage itself");
  }

  await mode("Code");
  await rail("Websites");
  await sleep(2500);
  if (await page(sees("Connect Vercel to see your websites"))) {
    await click("main .blank button", "");
    await until(sees("Keys are kept in this computer"), "keys page from Websites");
    check(true, "Keys: the Websites page opens the Keys page");
  }


  // The page itself, reachable from both modes.
  await rail("Keys");
  await until(all("Add an", "Sign-up storage", "Open LinkedIn Developers"), "keys page");
  check(await page(all("How to get this key, step by step", "Add a backup key (optional)") + " || " + sees("Get a Vercel token")), "Keys: directions and the key buttons are shown");
  check(await page(`!!document.querySelector('input[type=password][aria-label="Vercel token"]') && !!document.querySelector('input[type=password][aria-label="LinkedIn token"]')`), "Keys: key fields are password fields");
  check(await page(all("Nothing to do here", "Use storage I made myself (advanced)")), "Keys: the Blob card says StartIt sets it up and folds away the manual token");
  await mode("Business");
  await rail("Keys");
  await until(sees("Keys are kept in this computer"), "keys page in Launchpad");
  check(true, "Keys: the rail shows Keys in both Forge and Launchpad");

  // A local model needs no key and can be added right here.
  await click('[aria-label="Add an AI account"] button', "On this computer");
  const card = `[...document.querySelectorAll(".keys-card")].find((s) => s.textContent.includes("Not saved yet"))`;
  const input = (label) => `[...${card}.querySelectorAll("label")].find((l) => l.textContent.trim().startsWith(${JSON.stringify(label)})).querySelector("input")`;
  await setText(input("Name"), "E2E keys local");
  await setText(input("Which AI"), "e2e-keys-model");
  await page(`${card}.querySelector("button[type=submit]").click()`);
  await untilTrue(async () => (await ipc("provider_list")).some((p) => p.label === "E2E keys local"), "local provider saved");
  const saved = (await ipc("provider_list")).find((p) => p.label === "E2E keys local");
  check(saved.kind === "openai_compatible" && saved.has_key === false && saved.model === "e2e-keys-model", "Keys: a local provider is added without a key");
  await until(`!!document.querySelector('[aria-label="E2E keys local"]') && document.querySelector('[aria-label="E2E keys local"]').textContent.includes("Ready ✓")`, "ready status");
  check(true, "Keys: the local provider shows as ready");
  check(query("SELECT COUNT(*) AS n FROM audit_events WHERE action='provider.save' AND target='E2E keys local'")[0].n >= 1, "Keys: saving the provider is audited");

  // Backups need a main key; refused links; no command returns a key.
  const noMain = await ipcError("key_backup_save", { service: "provider", id: saved.id, token: "not-a-real-key" });
  check(noMain.includes("main key first"), "Keys: a backup key needs a main key first");
  check((await ipcError("key_backup_save", { service: "provider", id: saved.id, token: "has space" })).includes("does not look like a key"), "Keys: a key with spaces is refused");
  for (const url of ["https://evil.example.com/", "http://vercel.com/", "https://vercel.com.evil.example/"]) {
    check((await ipcError("open_help_link", { url })).includes("not one StartIt opens"), `Keys: the link ${url} is refused`);
  }
  check(JSON.stringify(await ipc("provider_list")).includes("api_key") === false && !JSON.stringify(await ipc("keys_status")).toLowerCase().includes("token\":\""), "Keys: status never contains a key");

  await page(`document.querySelectorAll("main details").forEach((d) => (d.open = true))`);
  await click('[aria-label="E2E keys local"] button', "Remove");
  await confirmDialog();
  await untilTrue(async () => !(await ipc("provider_list")).some((p) => p.label === "E2E keys local"), "provider removed");
  check(query("SELECT COUNT(*) AS n FROM audit_events WHERE action='key.remove'")[0].n >= 1, "Keys: removing is audited (key.remove)");
  noProblemsSince(before, "Keys page");
});

await step("Close to tray setting", async () => {
  const before = problems.length;
  const stored = () => query("SELECT value FROM settings WHERE key='window.close_to_tray'")[0]?.value ?? null;
  const original = await ipc("close_to_tray_get");
  const rawOriginal = stored();
  console.log(`     close_to_tray was ${original} (stored: ${rawOriginal === null ? "not set" : rawOriginal})`);
  try {
    await rail("Settings");
    await until(sees("Keep running when I close the window"), "settings");
    const box = `[...document.querySelectorAll("label.set-row")].find((l) => l.textContent.includes("Keep running when I close")).querySelector("input")`;
    await until(`${box}.checked === ${original}`, "the box to show the stored setting", 5).catch(() => {});
    check((await page(`${box}.checked`)) === original, `Close to tray: the box shows the stored setting (${original})`);
    await page(`${box}.click()`);
    await untilTrue(async () => (await ipc("close_to_tray_get")) === !original, "flipped");
    check(stored() === (original ? "0" : "1") && (await page(`${box}.checked`)) === !original, "Close to tray: toggling in the UI changes the stored setting");
    const audit = query("SELECT target,outcome FROM audit_events WHERE action='settings.close_to_tray' ORDER BY id DESC LIMIT 1")[0];
    check(audit?.target === (original ? "off" : "on") && audit.outcome === "ok", "Close to tray: the change is audited");
    await page(`${box}.click()`);
    await untilTrue(async () => (await ipc("close_to_tray_get")) === original, "flipped back");
    check(stored() === (original ? "1" : "0"), "Close to tray: toggling again restores it");
  } finally {
    if ((await ipc("close_to_tray_get")) !== original || (rawOriginal !== null && stored() !== rawOriginal)) await ipc("close_to_tray_set", { on: original });
    if (rawOriginal !== null && stored() !== rawOriginal) console.log(`     note: stored value is ${stored()}, was ${rawOriginal}`);
  }
  check((await ipc("close_to_tray_get")) === original, "Close to tray: the original setting is restored (the window was not closed)");
  noProblemsSince(before, "Close to tray setting");
});

// Plain-language help: every page explains itself, and Start here is computed from real state.
const SCREENS = process.env.STARTIT_SCREENS ?? join(tmpdir(), "startit-e2e-screens");
mkdirSync(SCREENS, { recursive: true });
// Every screen is saved in both themes, so colour changes can be looked at side by side.
const shoot = async (name) => {
  const was = await page(`document.documentElement.dataset.theme`);
  for (const theme of ["light", "dark"]) {
    await page(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
    await sleep(900);
    const shot = await send("Page.captureScreenshot", { format: "png" });
    const file = join(SCREENS, `${name}-${theme}.png`);
    writeFileSync(file, Buffer.from(shot.result.data, "base64"));
    console.log(`     screenshot: ${file}`);
  }
  await page(`document.documentElement.dataset.theme = ${JSON.stringify(was)}`);
};

await step("Every page has a help box", async () => {
  const before = problems.length;
  const pages = [
    ["Code", "To-do", "board"], ["Code", "Progress", "dashboard"], ["Code", "Checks", "tests"], ["Code", "Websites", "deploy"], ["Code", "Posts", "shiplog"],
    ["Code", "AI helpers", "agents-helpers"], ["Code", "Activity", "audit"],
    ["Business", "Idea", "venture"], ["Business", "Review", "warroom"], ["Business", "Advice", "cofounder"],
    ["Business", "Design", "moodboard"], ["Business", "Website", "landing"], ["Business", "People", "leads"], ["Business", "Customer quotes", "testimonials"],
    ["Business", "Keys", "keys"],
  ];
  for (const [area, label, id] of pages) {
    await mode(area);
    await page(`window.__more.disconnect()`);
    await rail(label);
    await until(`!!document.querySelector('main [data-howto="${id}"]')`, `${label} help box`);
    await shoot(`page-${id}`);
    await page(`(window.__openAll(), document.querySelectorAll("details.more").forEach((d) => (d.open = true)))`);
    // It starts closed; open it, as a person would.
    await page(`(() => { const b = document.querySelector('main [data-howto="${id}"] button.howto-head'); if (b.getAttribute("aria-expanded") !== "true") b.click(); })()`);
    const text = await page(`document.querySelector('main [data-howto="${id}"]').innerText`);
    check(text.includes("What this is") && text.includes("How to use it") && (await page(`document.querySelectorAll('main [data-howto="${id}"] ol li').length >= 2`)), `${label}: help box has 'What this is' and numbered steps`);
  }

  // Help never opens by itself.
  await mode("Code");
  await rail("To-do");
  await until(`!!document.querySelector('main [data-howto="board"]')`, "board help");
  await rail("Progress");
  await rail("To-do");
  await until(`!!document.querySelector('main [data-howto="board"]')`, "board help again");
  check(await page(`document.querySelector('main [data-howto="board"] button.howto-head').getAttribute("aria-expanded") === "false"`), "Help box: starts closed on every visit");
  await page(`document.querySelector('main [data-howto="board"] button.howto-head').click()`);
  await shoot("board");
  await rail("Posts");
  await until(`!!document.querySelector('main [data-howto="shiplog"]')`, "shiplog");
  await shoot("shiplog");

  // Home is read from real state: the idea, write-up, review and page made above exist.
  await mode("Business");
  await rail("Home");
  await until(`!!document.querySelector(".start [data-step]")`, "Home");
  await until(`document.querySelector('.start [data-step="test"]').dataset.done === "true"`, "review step", 20);
  const done = (id) => page(`document.querySelector('.start [data-step="${id}"]').dataset.done`);
  const real = (sql) => String(query(sql, ventureId)[0].n > 0);
  check((await done("idea")) === real("SELECT COUNT(*) AS n FROM brief_versions WHERE venture_id=?"), "Home: the idea step matches the database");
  check((await done("test")) === real("SELECT COUNT(*) AS n FROM war_room_reports WHERE venture_id=?"), "Home: the review step matches the database");
  check((await done("page")) === real("SELECT COUNT(*) AS n FROM landing_pages WHERE venture_id=? AND live_url IS NOT NULL AND live_url != ''"), "Home: the page step needs a published address");
  check((await done("share")) === real("SELECT COUNT(*) AS n FROM leads WHERE venture_id=? AND source='landing'"), "Home: the share step matches the database");
  const ticked = await page(`document.querySelectorAll('.start [data-done="true"]').length`);
  check(await page(sees(`${ticked} of 5 steps done`)), "Home: the progress line agrees with the ticks");
  check(await page(`document.querySelectorAll(".start li.next").length === 1 && !!document.querySelector(".start .now button.primary")`), "Home: exactly one next step is pointed out");
  await shoot("home");
  await rail("Share");
  await until(`document.querySelector(".page-bar h1")?.textContent === "Share"`, "share page");
  await until(sees("Your link"), "share body");
  check(true, "Share: says what is needed or shows the link");
  await shoot("share");
  await rail("Review");
  await until(`!!document.querySelector(".step-next")`, "step footer");
  await shoot("test-step");

  await mode("Business");
  await rail("Keys");
  await until(`!!document.querySelector('main [data-howto="keys"]')`, "keys");
  await shoot("keys");
  await rail("Website");
  await until(`!!document.querySelector("iframe.lp-preview")`, "landing preview");
  await shoot("landing");
  noProblemsSince(before, "Help boxes");
});

await step("Cleanup", async () => {
  await rail("Idea");
  await until(sees("Your write-up"), "idea page");
  await openIdeas();
  await click(".lp-picker .menu button", "Delete");
  await confirmDialog();
  await untilTrue(() => !ventureRow(), "venture deleted");
  check(query("SELECT COUNT(*) AS n FROM brief_versions WHERE venture_id=?", ventureId)[0].n === 0 && query("SELECT COUNT(*) AS n FROM landing_pages WHERE venture_id=?", ventureId)[0].n === 0, "Venture: deleting removes its brief, reports and landing page");
  await ipc("moodboard_delete", { id: globalThis.profileId });
});

await mode("Code");
for (const p of await ipc("provider_list")) await ipc("provider_delete", { id: p.id });
check(await ipc("audit_verify"), "audit hash chain is intact");
check(problems.length === 0, "no page errors in the whole run");
if (problems.length) console.log(problems.join("\n"));
const failed = results.filter(([ok]) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
model.close();
site.close();
socket.close();
