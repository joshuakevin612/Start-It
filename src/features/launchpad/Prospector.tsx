import { useCallback, useEffect, useState } from "react";
import HowTo from "../../components/HowTo";
import { launchpadApi, type Icp, type Prospect, type Venture } from "../../ipc/launchpad";
import { useStore } from "../../store";
import { Busy, useHasProvider, useJob } from "./common";

const FIELDS: { key: keyof Icp; label: string; help: string }[] = [
  { key: "who", label: "Who are they?", help: "For example: small plumbing firms that send paper invoices." },
  { key: "size", label: "How big are they?", help: "For example: 2 to 20 employees." },
  { key: "pain", label: "What problem do they have?", help: "The problem your idea solves for them." },
  { key: "where_to_find", label: "Where could they be found?", help: "Directories, communities or signs that point to such a company." },
  { key: "avoid", label: "Who should be left out?", help: "Optional." },
];

const CHECK = {
  confirmed: "Source checked: the company and the quote are on the page",
  partial: "Source opened: the company is on the page but the quote was not found",
  unconfirmed: "Not confirmed: the page could not be opened or does not mention the company",
} as const;

export default function Prospector({ venture, onAdded }: { venture: Venture; onAdded: () => void }) {
  const { fail, say } = useStore();
  const { busy, run, cancel } = useJob();
  const hasProvider = useHasProvider();
  const id = venture.id;
  const [icp, setIcp] = useState<Icp | null>(null);
  const [saved, setSaved] = useState<Icp | null>(null);
  const [items, setItems] = useState<Prospect[]>([]);
  const [showDismissed, setShowDismissed] = useState(false);
  const empty: Icp = { who: "", size: "", pain: "", where_to_find: "", avoid: "" };

  const load = useCallback(async () => {
    try {
      const [i, p] = await Promise.all([launchpadApi.icp(id), launchpadApi.prospects(id)]);
      setIcp(i ?? empty);
      setSaved(i);
      setItems(p);
    } catch (e) {
      fail(e);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, fail]);
  useEffect(() => void load(), [load]);

  const dirty = icp !== null && JSON.stringify(icp) !== JSON.stringify(saved ?? empty);

  async function draft() {
    const r = await run((rid) => launchpadApi.draftIcp(id, rid));
    if (r) {
      setIcp(r);
      setSaved(r);
    }
  }

  async function save() {
    try {
      const r = await launchpadApi.saveIcp(id, icp!);
      setIcp(r);
      setSaved(r);
      say("Saved");
    } catch (e) {
      fail(e);
    }
  }

  async function search() {
    if (dirty) await save();
    const found = await run((rid) => launchpadApi.searchProspects(id, rid));
    if (found) {
      say(found.length ? `Found ${found.length} new ${found.length === 1 ? "company" : "companies"}` : "Nothing new was found this time");
      await load();
    }
  }

  async function act(action: () => Promise<unknown>, message?: string) {
    try {
      await action();
      if (message) say(message);
      await load();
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

  const shown = items.filter((p) => showDismissed || p.status !== "dismissed");

  return (
    <div className="prospector">
      <HowTo
        id="prospector"
        what="StartIt searches the web for real companies that match the kind of customer you describe, then opens each page itself to check what was claimed. It never makes up a company or an email address."
        steps={[
          "Describe your ideal customer, or click “Write it for me” to start from your idea.",
          "Click “Search the web”. This needs an AI account that can search the web (Claude or Gemini, for example); add one on the Keys page.",
          "Read each result. “Source checked” means StartIt saw the company on the page. An email is shown only when it is written on the company's own website.",
          "Click “Add to my people” to put a company with a found email on your list, then write to them yourself.",
        ]}
      />
      {hasProvider === false && <p className="hint">Add an AI account on the Keys page first.</p>}
      {icp && (
        <div className="lp-section">
          {FIELDS.map((f) => (
            <label key={f.key}>
              <span>{f.label}</span>
              <textarea rows={2} value={icp[f.key]} placeholder={f.help} onChange={(e) => setIcp({ ...icp, [f.key]: e.target.value })} />
            </label>
          ))}
          <div className="actions">
            <button disabled={busy} onClick={() => void draft()}>
              Write it for me
            </button>
            <button disabled={busy || !dirty || !icp.who.trim()} onClick={() => void save()}>
              Save
            </button>
            <button className="primary" disabled={busy || !icp.who.trim()} onClick={() => void search()}>
              Search the web
            </button>
            <Busy busy={busy} cancel={cancel} label="Working… a web search can take a minute" />
          </div>
        </div>
      )}
      {items.length > 0 && (
        <>
          <div className="actions">
            <label>
              <input type="checkbox" checked={showDismissed} onChange={(e) => setShowDismissed(e.target.checked)} /> Show the ones I hid
            </label>
          </div>
          {shown.map((p) => (
            <section key={p.id} className="lp-section prospect">
              <div className="lp-section-head">
                <h3>{p.company}</h3>
                <span className={`pill ${p.source_check}`}>{p.source_check === "confirmed" ? "Source checked" : p.source_check === "partial" ? "Partly checked" : "Not confirmed"}</span>
              </div>
              <p>{p.why_fit}</p>
              <p className="hint">{CHECK[p.source_check]}.</p>
              <p className="hint">
                Website: {p.website} · Found on: {p.source_url}
              </p>
              {p.evidence && <blockquote>{p.evidence}</blockquote>}
              {p.contact_name && (
                <p className="hint">
                  Possible contact: {p.contact_name}
                  {p.contact_role ? `, ${p.contact_role}` : ""} — {p.name_on_page ? "this name is on a page StartIt opened" : "not confirmed on any page"}
                </p>
              )}
              {p.email ? (
                <p>
                  Email: <strong>{p.email}</strong> <span className="hint">(written on {p.email_page})</span>
                </p>
              ) : (
                <p className="hint">No email address was found on their website. Use the contact form or a link on their site.</p>
              )}
              <div className="actions">
                {p.status === "saved" ? (
                  <span className="hint">On your list of people</span>
                ) : (
                  <button className="primary" disabled={!p.email || p.status === "dismissed"} onClick={() => void act(async () => { await launchpadApi.prospectToPeople(p.id); onAdded(); }, "Added to your people")}>
                    Add to my people
                  </button>
                )}
                <button onClick={() => void copy(p.website)}>Copy the website address</button>
                {p.status === "new" && <button onClick={() => void act(() => launchpadApi.dismissProspect(p.id))}>Hide</button>}
                {p.status === "dismissed" && <button onClick={() => void act(() => launchpadApi.restoreProspect(p.id))}>Show again</button>}
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
