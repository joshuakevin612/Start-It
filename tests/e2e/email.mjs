// Drives Prospector in the real running app (see phase34.mjs for how to start it).
// A local mock model and a local test website stand in for the web; no real service is called.
//   node tests/e2e/prospector.mjs
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:net";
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

// A tiny mail server that keeps what it is told.
let received = "";
const smtp = createServer((c) => {
  let data = false, buffer = "";
  c.write("220 test\r\n");
  c.on("data", (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\r\n")) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 2);
      received += line + "\n";
      if (data && line !== ".") continue;
      if (line === "DATA") (data = true), c.write("354 go\r\n");
      else if (line === "QUIT") c.end("221 bye\r\n");
      else (data = false), c.write("250 ok\r\n");
    }
  });
});
await new Promise((r) => smtp.listen(2525, "127.0.0.1", r));

const fill = (selector, value) =>
  page(`((el) => { const proto = Object.getPrototypeOf(el); Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event("input", { bubbles: true })); })(document.querySelector(${JSON.stringify(selector)}))`);

await send("Runtime.enable");
// The keychain is shared with the installed app: never touch a real Gmail password.
if (await ipc("gmail_status")) throw new Error("a Gmail account is already saved on this computer; this test would remove it");
let venture;
try {
  venture = await ipc("venture_create", { name: `Email e2e ${Date.now()}`, workspaceId: null });
  await page(`localStorage.setItem("startit.launchpad.venture", ${JSON.stringify(venture.id)})`);
  await send("Page.reload");
  await sleep(2000);
  await until(`!!document.querySelector(".path-rail button.active")`, "app");

  await click(".rail button", "Keys");
  await until(`!!document.querySelector('[aria-label="Gmail app password"]')`, "Gmail card");
  await page(`document.querySelectorAll("main details").forEach((d) => (d.open = true))`);
  await fill('[aria-label="Your Gmail address"]', "me@gmail.com");
  await fill('[aria-label="Gmail app password"]', "abcd efgh ijkl mnop");
  await click('[aria-label="Gmail"] button', "Save");
  await until(sees("Connected ✓ me@gmail.com"), "saved account");
  check(true, "Keys: Gmail is checked and saved");

  const lead = await ipc("crm_add", { ventureId: venture.id, email: "ann@example.com", name: "Ann", note: "" });
  await click(".rail button", "People");
  await click(".people-list button", "Ann");
  await click(".page button", "Write it myself");
  await until(`!!document.querySelector(".lead-draft textarea")`, "editor");
  await fill(".lead-draft input", "A quick question");
  await fill(".lead-draft textarea", "Would you try it next week?");
  received = "";
  await click(".lead-draft button", "Send");
  await until(`!!document.querySelector(".dialog")`, "confirmation");
  check(await page(sees("ann@example.com")) && !received.includes("DATA"), "nothing is sent before the owner confirms");
  await click(".dialog button", "Send it");
  await until(() => query("SELECT COUNT(*) AS n FROM lead_events WHERE lead_id=? AND kind='sent'", lead)[0].n === 1, "sent record");
  check(received.includes("RCPT TO:<ann@example.com>") && received.includes("Would you try it next week?"), "the mail server got the message");
  check(query("SELECT stage FROM leads WHERE id=?", lead)[0].stage === "contacted", "the person moves to contacted");
  await until(sees("Email sent"), "history");
  check(problems.length === 0, "no page errors");
  if (problems.length) console.log(problems.join("\n"));
} catch (e) {
  failed++;
  console.log("FAIL " + e.message);
  console.log((await page(`document.body.innerText.slice(0, 900)`)).replace(/\s+/g, " "));
} finally {
  await ipc("gmail_remove").catch(() => {});
  if (venture) await ipc("venture_delete", { id: venture.id }).catch(() => {});
  console.log(failed ? `${failed} FAILED` : "all checks passed");
  smtp.close(); socket.close();
  process.exitCode = failed ? 1 : 0;
}
