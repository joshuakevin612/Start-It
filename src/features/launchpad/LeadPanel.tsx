import { useCallback, useEffect, useState } from "react";
import { launchpadApi, type Lead, type LeadDraft, type LeadEvent, type LeadStage } from "../../ipc/launchpad";
import { keysApi } from "../../ipc/keys";
import { goTo } from "../../nav";
import { useStore } from "../../store";
import { Busy, ProviderNotice, Section, useJob } from "./common";
import { dateMs, dateValue, REPLY_LABELS, STAGES, stageLabel } from "./lib";

const KINDS: Record<LeadEvent["kind"], string> = { added: "Added", stage: "Stage changed", note: "Note", draft: "Email draft", sent: "Email sent" };

export default function LeadPanel({ lead, reload, close }: { lead: Lead; reload: () => Promise<unknown>; close: () => void }) {
  const { fail, say, ask } = useStore();
  const { busy, run, cancel } = useJob();
  const [events, setEvents] = useState<LeadEvent[]>([]);
  const [tags, setTags] = useState(lead.tags);
  const [note, setNote] = useState("");
  const [reply, setReply] = useState("");
  const [draft, setDraft] = useState<LeadDraft | null>(null);
  const [gmail, setGmail] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  useEffect(() => void keysApi.gmailAddress().then(setGmail, fail), [fail]);
  const history = useCallback(() => launchpadApi.leadEvents(lead.id).then(setEvents, fail), [lead.id, fail]);
  useEffect(() => void history(), [history]);
  useEffect(() => setTags(lead.tags), [lead.tags]);

  async function change(action: () => Promise<unknown>) {
    try {
      await action();
      await reload();
      await history();
    } catch (e) {
      fail(e);
    }
  }

  async function write() {
    const result = await run((requestId) => launchpadApi.draftLeadEmail(lead.id, reply, requestId));
    if (result) setDraft(result);
    await history();
  }

  async function send() {
    if (!draft) return;
    const ok = await ask(`Send this email now?\n\nFrom: ${gmail}\nTo: ${lead.email}\nSubject: ${draft.subject}\n\nOnce sent it cannot be taken back.`, { confirmLabel: "Send it" });
    if (ok === null) return;
    setSending(true);
    await change(async () => {
      await launchpadApi.sendLeadEmail(lead.id, draft.subject, draft.body);
      setDraft(null);
      say(`Sent to ${lead.email}`);
    });
    setSending(false);
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      say(`${what} copied`);
    } catch (e) {
      fail(e);
    }
  }

  async function remove() {
    const ok = await ask(`Delete ${lead.email} and everything noted about them? This cannot be undone.`, { confirmLabel: "Delete this person" });
    if (ok === null) return;
    await launchpadApi.deleteLead(lead.id).then(async () => {
      close();
      await reload();
    }, fail);
  }

  return (
    <Section title={lead.name || lead.email} aside={<button onClick={close}>Close</button>}>
      <p>
        {lead.email} · {lead.source === "manual" ? "added by you" : "signed up on your landing page"}
      </p>
      {lead.message && <p className="hint">They wrote: {lead.message}</p>}
      <div className="lead-form">
        <label>
          <span>Where do things stand?</span>
          <select value={lead.stage} onChange={(e) => void change(() => launchpadApi.setLeadStage(lead.id, e.target.value as LeadStage))}>
            {STAGES.map((s) => (
              <option key={s} value={s}>
                {stageLabel(s)}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Tags (separate with commas)</span>
          <input value={tags} onChange={(e) => setTags(e.target.value)} />
        </label>
        <button onClick={() => void change(() => launchpadApi.setLeadTags(lead.id, tags))}>Save tags</button>
        <label>
          <span>Remind me to follow up on</span>
          <input type="date" value={dateValue(lead.follow_up)} onChange={(e) => void change(() => launchpadApi.setLeadFollowUp(lead.id, dateMs(e.target.value)))} />
        </label>
        <label>
          <span>Note</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <button
          disabled={!note.trim()}
          onClick={() =>
            void change(async () => {
              await launchpadApi.addLeadNote(lead.id, note);
              setNote("");
            })
          }
        >
          Add note
        </button>
      </div>
      <h3>Write to them</h3>
      <p className="hint">Check every word and link. Nothing sends until you confirm.</p>
      <ProviderNotice />
      <label>
        <span>If they replied, paste their reply here (optional)</span>
        <textarea rows={3} value={reply} onChange={(e) => setReply(e.target.value)} />
      </label>
      <div className="actions">
        <button className={draft ? "" : "primary"} disabled={busy} onClick={() => void write()}>
          Draft an email
        </button>
        {!draft && <button onClick={() => setDraft({ reply_type: "none", subject: "", body: "" })}>Write it myself</button>}
        <Busy busy={busy} cancel={cancel} label="Writing…" />
      </div>
      {draft && (
        <div className="lead-draft">
          {draft.reply_type !== "none" && <p>The AI reads their reply as: {REPLY_LABELS[draft.reply_type]}</p>}
          <label>
            <span>Subject</span>
            <input value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} />
          </label>
          <label>
            <span>Message</span>
            <textarea rows={10} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
          </label>
          <div className="actions">
            {gmail ? (
              <button className="primary" disabled={sending || !draft.subject.trim() || !draft.body.trim()} onClick={() => void send()}>
                {sending ? "Sending…" : "Send"}
              </button>
            ) : (
              <button onClick={() => goTo("keys")}>Connect Gmail to send from here</button>
            )}
            <button onClick={() => void copy(lead.email, "Email address")}>Copy their address</button>
            <button onClick={() => void copy(draft.subject, "Subject")}>Copy the subject</button>
            <button onClick={() => void copy(draft.body, "Message")}>Copy the message</button>
          </div>
        </div>
      )}
      <h3>History</h3>
      {events.length === 0 ? (
        <p className="hint">Signed up {new Date(lead.captured_at).toLocaleString()}. Notes and changes will show here.</p>
      ) : (
        <ul className="lp-list">
          {events.map((e) => (
            <li key={e.id} className="lead-event">
              {new Date(e.at).toLocaleString()} · {KINDS[e.kind]}: {e.text}
            </li>
          ))}
        </ul>
      )}
      <button onClick={() => void remove()}>Delete this person</button>
    </Section>
  );
}
