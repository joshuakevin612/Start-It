import { useCallback, useEffect, useState, type FormEvent } from "react";
import { launchpadApi, type Lead, type LeadStage, type Venture } from "../../ipc/launchpad";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import { goTo } from "../../nav";
import { useStore } from "../../store";
import More from "../../components/More";
import { Section } from "./common";
import LeadPanel from "./LeadPanel";
import Prospector from "./Prospector";
import { Analytics } from "./Growth";
import { STAGES, stageLabel } from "./lib";

export default function Leads({ venture }: { venture: Venture }) {
  const { fail, say } = useStore();
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const id = venture.id;
  const [openId, setOpenId] = useState<number | null>(null);
  const [filter, setFilter] = useState<LeadStage | "all">("all");
  const [form, setForm] = useState({ email: "", name: "", note: "" });
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => launchpadApi.leads(id).then(setLeads, fail), [id, fail]);
  useEffect(() => void load(), [load]);

  async function exportCsv() {
    try {
      const path = await launchpadApi.exportLeads(id);
      if (path) say(`Saved the list to ${path}`);
    } catch (e) {
      fail(e);
    }
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    try {
      const leadId = await launchpadApi.addLead(id, form.email, form.name, form.note);
      setForm({ email: "", name: "", note: "" });
      setAdding(false);
      setFilter("all");
      await load();
      setOpenId(leadId);
    } catch (err) {
      fail(err);
    }
  }

  const shown = leads?.filter((l) => filter === "all" || l.stage === filter) ?? [];
  const open = leads?.find((l) => l.id === openId);

  async function sync() {
    try {
      const r = await launchpadApi.syncLeads(id, true);
      const skipped = r.skipped.length ? `, ${r.skipped.length} skipped: ${r.skipped.join("; ")}` : "";
      say(`Brought in ${r.imported} new sign-up(s). ${r.duplicates} were already here and ${r.deleted} copies were removed from Vercel${skipped}`);
      await load();
    } catch (e) {
      fail(e);
    }
  }

  return (
    <>
      <div className="lp-section-head">
        <h2>People who are interested</h2>
        <div className="actions">
          <button onClick={() => setAdding((a) => !a)}>{adding ? "Close the form" : "Add a person"}</button>
          <button onClick={() => void load()}>Reload the list</button>
          <button title="Download new sign-ups from your private storage on Vercel, then delete the copies there" onClick={() => void sync()}>
            Check for new sign-ups
          </button>
          <button disabled={!leads?.length} onClick={() => void exportCsv()}>
            Save the list as a spreadsheet
          </button>
        </div>
      </div>
      <HowTo
        id="leads"
        what={
          <>
            Each <Term k="lead">person here</Term> is a possible customer: someone who signed up on your landing page, or someone you added yourself. Keep track of where each one stands; nothing here is made up.
          </>
        }
        steps={[
          "First publish your landing page (Landing page, then Publish) so visitors can reach it.",
          "When people have signed up, click “Check for new sign-ups”. You can also click “Add a person”.",
          "Click “Open” next to a person to set their stage, write notes, and have an email drafted for you to send from your own email app.",
          "Click “Save the list as a spreadsheet” to get a CSV file you can open in Excel.",
        ]}
      />
      <p className="hint">Checking downloads new sign-ups from your private storage on Vercel and then deletes the copies there, so after that they live only on this computer.</p>
      {adding && (
        <form className="lp-section lead-form" onSubmit={(e) => void add(e)}>
          <label>
            <span>Email (required)</span>
            <input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </label>
          <label>
            <span>Name</span>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label>
            <span>How you know them</span>
            <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          </label>
          <button className="primary" type="submit">
            Save this person
          </button>
        </form>
      )}
      {leads === null ? (
        <p className="hint">Loading…</p>
      ) : leads.length === 0 ? (
        <Section title="Nobody here yet">
          <p className="hint">
            Click “Add a person” to enter someone yourself. Sign-ups appear after your landing page is published, a visitor fills in its form, and you click “Check for new sign-ups”.
          </p>
          <button className="primary" onClick={() => goTo("landing")}>
            Go to the Landing page
          </button>
        </Section>
      ) : (
        <>
          <div className="lead-stages" role="group" aria-label="Show people at one stage">
            {(["all", ...STAGES] as const).map((st) => (
              <button key={st} aria-pressed={filter === st} className={filter === st ? "primary" : ""} onClick={() => setFilter(st)}>
                {st === "all" ? "Everyone" : stageLabel(st)} ({st === "all" ? leads.length : leads.filter((l) => l.stage === st).length})
              </button>
            ))}
          </div>
          {open && <LeadPanel key={open.id} lead={open} reload={load} close={() => setOpenId(null)} />}
          {shown.length === 0 ? (
            <p className="hint">Nobody is at this stage yet.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Added</th>
                  <th>Email</th>
                  <th>Name</th>
                  <th>Stage</th>
                  <th>Tags</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {shown.map((l) => (
                  <tr key={l.id}>
                    <td>{new Date(l.captured_at).toLocaleString()}</td>
                    <td>{l.email}</td>
                    <td>{l.name}</td>
                    <td>{stageLabel(l.stage)}</td>
                    <td>{l.tags}</td>
                    <td>
                      <button onClick={() => setOpenId(l.id)}>Open</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      <More label="Numbers">
        <Analytics venture={venture} />
      </More>
      <More label="Find companies that may need this">
        <Prospector venture={venture} onAdded={() => void load()} />
      </More>
    </>
  );
}
