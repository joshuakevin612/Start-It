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
  { id: "raise_summary", label: "One-page summary" },
  { id: "raise_memo", label: "Why they should invest" },
  { id: "raise_deck", label: "Slides for a pitch" },
  { id: "raise_assumptions", label: "What has to come true" },
  { id: "raise_dataroom", label: "Papers investors will ask for" },
];
const SIGNAL: Kinds = [
  { id: "signal_linkedin", label: "LinkedIn post" },
  { id: "signal_instagram", label: "Instagram caption" },
  { id: "signal_youtube", label: "YouTube script" },
  { id: "signal_email", label: "A few emails in a row" },
  { id: "signal_mail", label: "Postcard text" },
];
const CHECK = { confirmed: "Found on the page", partial: "Page opened, but it says something else", unconfirmed: "Not confirmed" } as const;
const STATUS = { draft: "New", approved: "Ready to use", rejected: "Not used", done: "Done" } as const;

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
          {i.source_check && <p className="hint">{CHECK[i.source_check]}: {i.source_url}</p>}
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
                {i.status !== "approved" && <button onClick={() => void act(() => launchpadApi.growthStatus(i.id, "approved"))}>Looks good</button>}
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
      say("Written. Nothing is sent until you do it yourself.");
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
        steps={["Start with the list.", "Click “Find events” or “Find conversations” (needs an AI account that can search the web, such as Claude or Gemini).", "Open the source to see it for yourself. Edit the comment, post it yourself, then click “Done”."]}
      />
      <ul className="rows">{agenda.map((a) => <li key={a}>{a}</li>)}</ul>
      <div className="actions">
        <button disabled={busy} onClick={() => void find("night_event", events.load)}>Find events</button>
        <button disabled={busy} onClick={() => void find("night_comment", comments.load)}>Find conversations</button>
        <Busy busy={busy} cancel={cancel} label="Searching… this can take a minute" />
      </div>
      {events.items.length > 0 && <h3>Events</h3>}
      <Items items={events.items} reload={events.load} doneLabel="Done" />
      {comments.items.length > 0 && <h3>Conversations, with a comment you could post</h3>}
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
  const waiting = s.drafts;
  return (
    <div className="numbers">
      <div className="figures">
        <span><b>{s.people}</b>{s.people === 1 ? "person" : "people"}</span>
        <span><b>{s.from_page}</b>signed up on your website</span>
        <span><b>{s.added_by_hand}</b>added by you</span>
        <span><b>{s.companies_found}</b>companies found</span>
      </div>
      <h3>New people each week</h3>
      <div className="weeks" role="img" aria-label="New people each week, last 8 weeks">
        {s.per_week.map(([from, n]) => (
          <span key={from} title={`Week of ${new Date(from).toLocaleDateString()}: ${n}`}>
            <small>{n || ""}</small>
            <i style={{ height: Math.max(3, (n / max) * 96) }} data-none={n === 0} />
            <small className="quiet">{new Date(from).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</small>
          </span>
        ))}
      </div>
      <h3>Where things stand</h3>
      <div className="bars wide-bars">
        {s.by_stage.map(([stage, n]) => (
          <span key={stage}>
            {stageLabel(stage as LeadStage)}
            <i style={{ ["--v" as string]: s.people ? n / s.people : 0 }} />
            <span>{n}</span>
          </span>
        ))}
      </div>
      {s.moves.length > 0 && <p className="hint">In the last 30 days: {s.moves.map(([stage, n]) => `${n} moved to “${stageLabel(stage as LeadStage)}”`).join(", ")}.</p>}
      {waiting > 0 && <p className="hint">{waiting} {waiting === 1 ? "draft is" : "drafts are"} waiting for you on the Share page.</p>}
      <p className="hint">Visits to your website are not counted.</p>
    </div>
  );
}
