import { useCallback, useEffect, useState } from "react";
import Fold from "../../components/Fold";
import HowTo from "../../components/HowTo";
import More from "../../components/More";
import { launchpadApi, type Analytics as Stats, type GrowthItem, type LeadStage, type Venture } from "../../ipc/launchpad";
import { useStore } from "../../store";
import { Busy, useJob } from "./common";
import { stageLabel } from "./lib";

type Kinds = { id: string; label: string }[];
const RAISE: Kinds = [
  { id: "raise_summary", label: "Executive summary" },
  { id: "raise_memo", label: "Investment memo" },
  { id: "raise_deck", label: "Pitch deck outline" },
  { id: "raise_assumptions", label: "Business assumptions" },
  { id: "raise_dataroom", label: "Data room summary" },
];
const SIGNAL: Kinds = [
  { id: "signal_linkedin", label: "LinkedIn post" },
  { id: "signal_instagram", label: "Instagram caption" },
  { id: "signal_youtube", label: "YouTube script" },
  { id: "signal_email", label: "Email sequence" },
  { id: "signal_mail", label: "Postcard copy" },
];
const CHECK = { confirmed: "Found on the page", partial: "Page opened, wording differs", unconfirmed: "Not confirmed" } as const;
const STATUS = { draft: "Waiting for you", approved: "Approved", rejected: "Not used", done: "Done" } as const;

/** One list of drafts with approve / edit / copy / done / delete. Nothing here sends or posts anything. */
function Items({ items, reload, doneLabel }: { items: GrowthItem[]; reload: () => void; doneLabel: string }) {
  const { fail, say, ask } = useStore();
  const [editing, setEditing] = useState<{ id: number; title: string; body: string } | null>(null);
  async function act(fn: () => Promise<unknown>, message?: string) {
    try {
      await fn();
      if (message) say(message);
      reload();
    } catch (e) {
      fail(e);
    }
  }
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      say("Copied");
    } catch (e) {
      fail(e);
    }
  }
  return (
    <>
      {items.map((i) => (
        <Fold key={i.id} className="growth-item" title={i.title} tag={<span className="hint">{STATUS[i.status]}</span>}>
          {i.source_check && <p className="hint">{CHECK[i.source_check]}. Source: {i.source_url}</p>}
          {editing?.id === i.id ? (
            <>
              <input value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
              <textarea rows={10} value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
              <div className="actions">
                <button className="primary" onClick={() => void act(async () => { await launchpadApi.growthEdit(i.id, editing.title, editing.body); setEditing(null); })}>Save</button>
                <button onClick={() => setEditing(null)}>Cancel</button>
              </div>
            </>
          ) : (
            <>
              <p style={{ whiteSpace: "pre-wrap" }}>{i.body}</p>
              <div className="actions">
                <button onClick={() => void copy(`${i.title}\n\n${i.body}`)}>Copy</button>
                <button onClick={() => setEditing({ id: i.id, title: i.title, body: i.body })}>Edit</button>
                {i.status !== "approved" && <button onClick={() => void act(() => launchpadApi.growthStatus(i.id, "approved"))}>Approve</button>}
                {i.status !== "done" && <button onClick={() => void act(() => launchpadApi.growthStatus(i.id, "done"))}>{doneLabel}</button>}
              </div>
              <More label="Remove">
                <div className="actions">
                {i.status !== "rejected" && <button onClick={() => void act(() => launchpadApi.growthStatus(i.id, "rejected"))}>Not useful</button>}
                <button
                  onClick={async () => {
                    if ((await ask(`Delete "${i.title}"? This cannot be undone.`, { confirmLabel: "Delete" })) !== null) await act(() => launchpadApi.growthDelete(i.id));
                  }}
                >
                  Delete
                </button>
                </div>
              </More>
            </>
          )}
        </Fold>
      ))}
    </>
  );
}

function useItems(id: string, prefix: string) {
  const fail = useStore((s) => s.fail);
  const [items, setItems] = useState<GrowthItem[]>([]);
  const load = useCallback(() => launchpadApi.growthItems(id, prefix).then(setItems, fail), [id, prefix, fail]);
  useEffect(() => void load(), [load]);
  return { items, load };
}

function Writer({ venture, kinds, prefix, doneLabel, what, steps, howtoId }: { venture: Venture; kinds: Kinds; prefix: string; doneLabel: string; what: string; steps: string[]; howtoId: string }) {
  const { say } = useStore();
  const { busy, run, cancel } = useJob();
  const { items, load } = useItems(venture.id, prefix);
  const [kind, setKind] = useState(kinds[0].id);
  const [note, setNote] = useState("");
  async function write() {
    const r = await run((rid) => launchpadApi.growthWrite(venture.id, kind, note, rid));
    if (r) {
      say("Written. Read it, change what you like, then use it yourself.");
      load();
    }
  }
  return (
    <div>
      <HowTo id={howtoId} what={what} steps={steps} />
      <label>
        <span>What do you want written?</span>
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          {kinds.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
        </select>
      </label>
      <label>
        <span>Anything it should know? (optional)</span>
        <input value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="actions">
        <button className="primary" disabled={busy} onClick={() => void write()}>Write it</button>
        <Busy busy={busy} cancel={cancel} label="Writing…" />
      </div>
      <Items items={items} reload={load} doneLabel={doneLabel} />
    </div>
  );
}

export function RaiseRoom({ venture }: { venture: Venture }) {
  return (
    <Writer
      venture={venture} kinds={RAISE} prefix="raise_" doneLabel="Mark as done" howtoId="raise-room"
      what="Documents for investors, written only from what StartIt knows about your idea. Anything it does not know is left as “To be filled in”; it never makes up numbers."
      steps={["Pick a document and click “Write it”.", "Read it and fill in every “To be filled in” yourself.", "Click “Copy” to paste it into your own document."]}
    />
  );
}

export function Signal({ venture }: { venture: Venture }) {
  return (
    <Writer
      venture={venture} kinds={SIGNAL} prefix="signal_" doneLabel="I sent it" howtoId="signal"
      what="Ready-to-edit posts, emails and scripts to get your idea in front of people. StartIt only writes drafts. You post or send them yourself, from your own accounts."
      steps={["Pick what you want and click “Write it”.", "Edit it so it sounds like you, then click “Copy”.", "Post or send it yourself, then click “I sent it” so you can keep track."]}
    />
  );
}

export function Nightshift({ venture }: { venture: Venture }) {
  const { say } = useStore();
  const { busy, run, cancel } = useJob();
  const [agenda, setAgenda] = useState<string[]>([]);
  const events = useItems(venture.id, "night_event");
  const comments = useItems(venture.id, "night_comment");
  useEffect(() => void launchpadApi.agenda(venture.id).then(setAgenda, () => {}), [venture.id, events.items.length, comments.items.length]);
  async function find(kind: "night_event" | "night_comment", reload: () => void) {
    const r = await run((rid) => launchpadApi.growthFind(venture.id, kind, rid));
    if (r) {
      say(r.length ? `Found ${r.length}` : "Nothing new was found this time");
      reload();
    }
  }
  return (
    <div>
      <HowTo
        id="nightshift"
        what="A weekly to-do list built from your real records, plus a search for events and conversations worth joining. Every find is checked against the page it came from. You decide what to use; nothing is posted for you."
        steps={["Read “This week”.", "Click “Find events” or “Find conversations” (needs an AI account that can search the web, such as Claude or Gemini).", "Open the source to see it for yourself. Edit the comment, post it yourself, then click “Done”."]}
      />
      <h3>This week</h3>
      <ul>{agenda.map((a) => <li key={a}>{a}</li>)}</ul>
      <div className="actions">
        <button disabled={busy} onClick={() => void find("night_event", events.load)}>Find events</button>
        <button disabled={busy} onClick={() => void find("night_comment", comments.load)}>Find conversations</button>
        <Busy busy={busy} cancel={cancel} label="Searching… this can take a minute" />
      </div>
      {events.items.length > 0 && <h3>Events</h3>}
      <Items items={events.items} reload={events.load} doneLabel="Done" />
      {comments.items.length > 0 && <h3>Conversations and drafted comments</h3>}
      <Items items={comments.items} reload={comments.load} doneLabel="I posted it" />
    </div>
  );
}

export function Analytics({ venture }: { venture: Venture }) {
  const fail = useStore((s) => s.fail);
  const [s, setS] = useState<Stats | null>(null);
  useEffect(() => void launchpadApi.analytics(venture.id).then(setS, fail), [venture.id, fail]);
  if (!s) return <p className="hint">Loading…</p>;
  const max = Math.max(1, ...s.per_week.map((w) => w[1]));
  return (
    <div>
      <p className="hint">These are counts of what is recorded in StartIt. Page visits are not measured, so no conversion rate is shown.</p>
      <p>
        <b>{s.people}</b> people ({s.from_page} from your page, {s.added_by_hand} added by you). <b>{s.testimonials_approved}</b> approved testimonials. <b>{s.companies_found}</b> companies found ({s.companies_confirmed} with a confirmed source). Drafts waiting: <b>{s.drafts}</b>; done: <b>{s.done}</b>.
      </p>
      {s.moves.length > 0 && (
        <p>In the last 30 days: {s.moves.map(([stage, n]) => `${n} moved to “${stageLabel(stage as LeadStage)}”`).join(", ")}.</p>
      )}
      <table>
        <thead><tr><th>Stage</th><th>People</th></tr></thead>
        <tbody>{s.by_stage.map(([st, n]) => <tr key={st}><td>{st.replace("_", " ")}</td><td>{n}</td></tr>)}</tbody>
      </table>
      <h3>New people each week (last 8 weeks)</h3>
      <div style={{ display: "flex", gap: 6, alignItems: "flex-end", height: 80 }} role="img" aria-label="New people per week">
        {s.per_week.map(([from, n]) => (
          <div key={from} title={`Week of ${new Date(from).toLocaleDateString()}: ${n}`} style={{ flex: 1, textAlign: "center" }}>
            <div style={{ height: Math.max(2, (n / max) * 60), background: "var(--muted)" }} />
            <small>{n}</small>
          </div>
        ))}
      </div>
    </div>
  );
}
