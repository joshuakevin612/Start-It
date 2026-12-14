// Drives Prospector in the real running app (see phase34.mjs for how to start it).
// A local mock model and a local test website stand in for the web; no real service is called.
//   node tests/e2e/prospector.mjs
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
  `<h1>Plumbing made calm</h1><p>Invoices without the paperwork. Owner: Dana Reyes. Email hello@plumbing-calm.example</p>`));
await new Promise((r) => site.listen(0, "127.0.0.1", r));
const siteUrl = `http://127.0.0.1:${site.address().port}`;
const calls = [];
const model = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const body = JSON.parse(raw);
    const system = body.messages.find((m) => m.role === "system")?.content ?? "";
    let text = "[]";
    if (system.includes("describe the ideal first customer")) text = JSON.stringify({ who: "Small plumbing firms", size: "2 to 10 staff", pain: "Late invoices", where_to_find: "Trade directories", avoid: "" });
    else if (system.includes("find real companies that match"))
      text = JSON.stringify([
        { company: "Plumbing made calm", website: siteUrl, why_fit: "A plumbing business", source_url: `${siteUrl}/about`, evidence: "Invoices without the paperwork", contact_name: "Dana Reyes", contact_role: "Owner" },
        { company: "Phantom Pipes Ltd", website: "https://phantom-pipes.example", why_fit: "Invented", source_url: `${siteUrl}/about`, evidence: "A sentence that is nowhere on that page", contact_name: "Nobody Real", contact_role: "CEO" },
      ]);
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
  // A model that cannot search first: the search must refuse to run.
  for (const p of savedProviders) await ipc("provider_delete", { id: p.id });
  const base = `http://127.0.0.1:${model.address().port}/v1`;
  await ipc("provider_save", { provider: { id: "", kind: "openai_compatible", label: "plain", base_url: base, model: "plain-model", priority: 1, enabled: true, input_price: null, output_price: null }, apiKey: null });
  const venture = await ipc("venture_create", { name: `Prospector e2e ${Date.now()}`, workspaceId: null });
  globalThis.ventureId = venture.id;
  await ipc("brief_save", { ventureId: venture.id, brief: { name: "Acme", one_liner: "Invoices for plumbers", problem: "Plumbers chase late payments", target_customer: "Plumbers", market: "", solution: "An invoicing app", differentiation: "", revenue_model: "", pricing: "", competitors: "", feasibility: "", risks: "", goals: "", open_questions: [] } });
  await ipc("prospector_save_icp", { ventureId: venture.id, icp: { who: "Plumbing firms", size: "", pain: "", where_to_find: "", avoid: "" } });
  const refused = await page(`window.__TAURI_INTERNALS__.invoke("prospector_search", { ventureId: ${JSON.stringify(venture.id)}, requestId: "r0" }).then(() => "", (e) => String(e))`);
  check(refused.includes("cannot search the web") && calls.length === 0, "a model that cannot search the web is refused before any request is made");
  for (const p of await ipc("provider_list")) await ipc("provider_delete", { id: p.id });
  await ipc("provider_save", { provider: { id: "", kind: "openai_compatible", label: "search", base_url: base, model: "e2e-search-model", priority: 1, enabled: true, input_price: null, output_price: null }, apiKey: null });

  await page(`localStorage.setItem("startit.launchpad.venture", ${JSON.stringify(venture.id)})`);
  await send("Page.reload");
  await sleep(2000);
  await until(sees("Your path"), "app");
  await click(".rail button", "Talk to people");
  await until(`!!document.querySelector("details.more")`, "leads page");
  await page(`document.querySelectorAll("details.more").forEach((d) => (d.open = true))`);
  await until(sees("Write it for me"), "Prospector form");
  check(await page(`document.querySelector(".prospector textarea").value === "Plumbing firms"`), "the saved ideal customer is shown");
  await click(".prospector button", "Write it for me");
  await until(`document.querySelector(".prospector textarea").value === "Small plumbing firms"`, "drafted customer");
  check(query("SELECT icp FROM prospect_icp WHERE venture_id=?", venture.id)[0].icp.includes("Late invoices"), "the drafted customer is saved");
  await click(".prospector button", "Search the web");
  await until(sees("Phantom Pipes Ltd"), "results");
  const rows = query("SELECT company,source_check,email,name_on_page,site_key FROM prospects WHERE venture_id=?", venture.id);
  const real = rows.find((r) => r.company === "Plumbing made calm");
  const fake = rows.find((r) => r.company === "Phantom Pipes Ltd");
  check(real?.source_check === "confirmed" && real.name_on_page === 1, "a real page confirms the company and the contact's name");
  check(real.email === null, "an address on another domain than the website is not kept");
  check(fake?.source_check === "unconfirmed" && fake.name_on_page === 0 && fake.email === null, "an unsupported company is marked not confirmed, with no contact");
  check(await page(all("Source checked", "Not confirmed", "No email address was found")), "the page says what was and was not confirmed");
  check(await page(`[...document.querySelectorAll(".prospect button")].filter((b) => b.textContent.trim() === "Add to my people").every((b) => b.disabled)`), "nobody without a found email can be added");
  check(calls.some((c) => c.system.includes("never invent")), "the search prompt forbids inventing companies");
  // Searching again finds the same sites: nothing is listed twice.
  await click(".prospector button", "Search the web");
  await until(sees("Nothing new was found"), "second search");
  check(query("SELECT COUNT(*) AS n FROM prospects WHERE venture_id=?", venture.id)[0].n === 2, "the same website is not listed twice");
  await click(".prospect button", "Hide");
  await until(() => query("SELECT COUNT(*) AS n FROM prospects WHERE status='dismissed' AND venture_id=?", venture.id)[0].n === 1, "hidden");
  await until(`document.querySelectorAll(".prospect").length === 1`, "list refreshed");
  check(!(await page(sees("Phantom Pipes Ltd"))) || !(await page(sees("Plumbing made calm"))), "a hidden company leaves the list");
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
  if (globalThis.ventureId) await ipc("venture_delete", { id: globalThis.ventureId }).catch(() => {});
  for (const p of await ipc("provider_list")) await ipc("provider_delete", { id: p.id });
  console.log(failed ? `${failed} FAILED` : "all checks passed");
  model.close(); site.close(); socket.close();
  process.exitCode = failed ? 1 : 0;
}
