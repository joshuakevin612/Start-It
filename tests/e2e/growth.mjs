// Drives Raise Room, Signal, Nightshift and the numbers in the real running app (see phase34.mjs for how to start it).
// A local mock model and a local test website stand in for the web; no real service is called.
//   node tests/e2e/growth.mjs
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";

const PORT = 9222;
const database = join(process.env.APPDATA, "dev.startit.e2e", "startit.db");
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const target = targets.find((t) => t.type === "page" && /localhost:142[0-9]|tauri.localhost/.test(t.url));
if (!target || !existsSync(database)) throw new Error("start the app first");
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (socket.onopen = r));
let nextId = 0;
const waiting = new Map();
const problems = [];
socket.onmessage = ({ data }) => {
  const m = JSON.parse(data);
  if (m.id) waiting.get(m.id)?.(m);
  else if (m.method === "Runtime.exceptionThrown") problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") problems.push("console.error: " + m.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
};
const send = (method, params = {}) => new Promise((resolve) => { const id = ++nextId; waiting.set(id, resolve); socket.send(JSON.stringify({ id, method, params })); });
async function page(expression) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? "page error");
  return r.result.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, seconds = 30) {
  for (let i = 0; i < seconds * 5; i++) {
    if (await (typeof fn === "string" ? page(fn) : fn())) return;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const click = async (selector, text) => {
  await until(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.offsetParent && e.textContent.trim().startsWith(${JSON.stringify(text)})); if (!el || el.disabled) return false; el.click(); return true; })()`, `"${text}" button`, 10);
};
const sees = (t) => `document.body.innerText.includes(${JSON.stringify(t)})`;
const ipc = (c, a) => page(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(c)}, ${JSON.stringify(a ?? {})})`);
const query = (sql, ...args) => { const db = new DatabaseSync(database, { readOnly: true }); try { return db.prepare(sql).all(...args); } finally { db.close(); } };
let failed = 0;
const check = (ok, name) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}`); if (!ok) failed++; };

// A test website: one page names the company; nothing on it is an email address.
const site = createServer((req, res) => res.writeHead(200, { "content-type": "text/html" }).end(
  `<h1>Plumbing Founders Meetup</h1><p>Join us on 5 March in Pune.</p>`));
await new Promise((r) => site.listen(0, "127.0.0.1", r));
const siteUrl = `http://127.0.0.1:${site.address().port}`;
const calls = [];
const model = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const body = JSON.parse(raw);
    const system = body.messages.find((m) => m.role === "system")?.content ?? "";
    let text = JSON.stringify({ title: "One-page summary", body: "Problem: plumbers chase late payments.\nFunding: To be filled in." });
    if (system.includes("live web search"))
      text = JSON.stringify([{ title: "Plumbing Founders Meetup", source_url: `${siteUrl}/event`, evidence: "Join us on 5 March in Pune.", summary: "5 March, Pune", draft_comment: "Good question; I ask plumbers how they invoice." }]);
    calls.push({ system, text });
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));

await send("Runtime.enable");
const savedProviders = await ipc("provider_list");
async function run() {
  for (const p of savedProviders) await ipc("provider_delete", { id: p.id });
  const base = `http://127.0.0.1:${model.address().port}/v1`;
  await ipc("provider_save", { provider: { id: "", kind: "openai_compatible", label: "search", base_url: base, model: "e2e-search-model", priority: 1, enabled: true, input_price: null, output_price: null }, apiKey: null });
  const venture = await ipc("venture_create", { name: `Growth e2e ${Date.now()}`, workspaceId: null });
  globalThis.ventureId = venture.id;
  const blank = await ipc("venture_create", { name: `Growth blank ${Date.now()}`, workspaceId: null });
  globalThis.blankId = blank.id;
  const noBrief = await page(`window.__TAURI_INTERNALS__.invoke("growth_generate", { ventureId: ${JSON.stringify(blank.id)}, kind: "raise_summary", note: "", requestId: "r0" }).then(() => "", (e) => String(e))`);
  check(noBrief.includes("describe your idea first") && calls.length === 0, "nothing is written for an idea with no write-up (no model call)");
  await ipc("brief_save", { ventureId: venture.id, brief: { name: "Acme", one_liner: "Invoices for plumbers", problem: "Plumbers chase late payments", target_customer: "Plumbers", market: "", solution: "An invoicing app", differentiation: "", revenue_model: "", pricing: "", competitors: "", feasibility: "", risks: "", goals: "", open_questions: [] } });
  await send("Page.reload");
  await sleep(2000);
  await until(`!!document.querySelector(".path-rail button.active")`, "app");
  await page(`localStorage.setItem("startit.launchpad.venture", ${JSON.stringify(venture.id)})`);
  await send("Page.reload");
  await sleep(2000);
  await until(`!!document.querySelector(".path-rail button.active")`, "app again");
  const open = () => page(`document.querySelectorAll("details.more").forEach((d) => (d.open = true))`);
  await click(".rail button", "Review");
  await until(`!!document.querySelector('.reviewing, .review')`, "review page");
  await open();
  await click(".lp button", "Write it");
  await until(`!!document.querySelector(".growth-item, .fold")`, "written document", 30);
  const doc = query("SELECT kind,status,body FROM growth_items WHERE venture_id=?", venture.id)[0];
  check(doc?.kind === "raise_summary" && doc.status === "draft" && doc.body.includes("To be filled in"), "Raise Room: a document is saved as a draft that leaves unknowns blank");
  check(calls.at(-1).system.includes("Never invent") && calls.at(-1).system.includes("To be filled in"), "Raise Room: the prompt forbids invented numbers");
  await click(".growth-item button", "Looks good");
  await until(() => query("SELECT status FROM growth_items WHERE venture_id=?", venture.id)[0].status === "approved", "approved");
  check(true, "Raise Room: approving is saved");
  await click(".rail button", "Share");
  await click('.lp [role="tab"]', "This week");
  await until(sees("Find events"), "nightshift");
  await until(sees("Publish your website"), "agenda");
  check(true, "Nightshift: the agenda lists what is really missing");
  await click(".lp button", "Find events");
  await until(sees("Plumbing Founders Meetup"), "event", 40);
  const ev = query("SELECT source_check,kind FROM growth_items WHERE venture_id=? AND kind='night_event'", venture.id)[0];
  check(ev?.source_check === "confirmed", "Nightshift: a found event is confirmed against its page");
  await click(".lp button", "Find conversations");
  await until(`document.body.innerText.includes("Conversations, with a comment you could post")`, "conversations");
  const cm = query("SELECT body FROM growth_items WHERE venture_id=? AND kind='night_comment'", venture.id)[0];
  check(cm?.body.includes("Draft comment"), "Nightshift: a comment is drafted for the owner to post");
  await click(".rail button", "People");
  await click('.page [role="tab"]', "Numbers");
  await until(sees("Visits to your website are not counted"), "analytics");
  check(await page(`/\\b0\\s+people\\b/.test(document.body.innerText)`), "Analytics: shows real counts only, with no visit numbers");
  check(problems.length === 0, "no page errors");
  if (problems.length) console.log(problems.join("\n"));
}
const all = (...t) => t.map(sees).join(" && ");
try {
  await run();
} catch (e) {
  failed++;
  console.log("FAIL " + e.message);
  console.log((await page(`document.body.innerText.slice(0, 800)`)).replace(/\s+/g, " "));
} finally {
  for (const id of [globalThis.ventureId, globalThis.blankId]) if (id) await ipc("venture_delete", { id }).catch(() => {});
  for (const p of await ipc("provider_list")) await ipc("provider_delete", { id: p.id });
  console.log(failed ? `${failed} FAILED` : "all checks passed");
  model.close(); site.close(); socket.close();
  process.exitCode = failed ? 1 : 0;
}
