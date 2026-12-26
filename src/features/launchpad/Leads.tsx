import { useCallback, useEffect, useState, type FormEvent } from "react";
import { launchpadApi, type Lead, type LeadStage, type Venture } from "../../ipc/launchpad";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import { goTo } from "../../nav";
import { useStore } from "../../store";
import { Segments } from "../../components/Tabs";
import PageBar from "../journey/PageBar";
import LeadPanel from "./LeadPanel";
import Prospector from "./Prospector";
import { Analytics } from "./Growth";
import { STAGES, stageLabel, timeAgo } from "./lib";

export default function Leads({ venture }: { venture: Venture }) {
  const { fail, say } = useStore();
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const id = venture.id;
  const [openId, setOpenId] = useState<number | null>(null);
  const [filter, setFilter] = useState<LeadStage | "all">("all");
  const [form, setForm] = useState({ email: "", name: "", note: "" });
  const [tab, setTab] = useState<"list" | "find" | "numbers">("list");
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
      say(`${r.imported ? `${r.imported} new` : "No new sign-ups"}${skipped}`);
      await load();
    } catch (e) {
      fail(e);
    }
  }

  return (
    <>
      <PageBar title="People" view="leads">
        <Segments
          label="People"
          value={tab}
          onPick={setTab}
          items={[
            { id: "list", label: "Your list" },
            { id: "find", label: "Find companies" },
            { id: "numbers", label: "Numbers" },
          ]}
        />
        {tab === "find" ? (
          <HowTo
            id="prospector"
            what="StartIt searches the web for real companies that match the kind of customer you describe, then opens each page itself to check what was claimed. It never makes up a company or an email address."
            steps={[
              "Describe your ideal customer, or click “Write it for me” to start from your idea.",
              "Click “Search the web”. This needs an AI account that can search the web (Claude or Gemini, for example); add one on the Keys page.",
              "Read each result. “Checked” means StartIt saw the company on the page. An email is shown only when it is written on the company's own website.",
              "Click “Add to my people” to put a company with a found email on your list, then write to them yourself.",
            ]}
          />
        ) : (
          <HowTo
            id="leads"
            what={
              <>
                Each <Term k="lead">person</Term> signed up on your website or was added by you.
              </>
            }
            steps={["Click “Check for sign-ups”, or add someone yourself.", "Open a person to set where things stand, write a note or draft an email.", "“Find companies” searches the web for businesses that match your customer."]}
          />
        )}
      </PageBar>
      {tab === "numbers" && (
        <div className="panel narrow">
          <Analytics venture={venture} />
        </div>
      )}
      {tab === "find" && (
        <div className="panel narrow">
          <Prospector venture={venture} onAdded={() => void load()} />
        </div>
      )}
      {tab === "list" && (
        <div className={`people${open ? " has-open" : ""}`}>
          <section className="panel">
            <header className="panel-head">
              {!!leads?.length && (
                <div className="lead-stages" role="group" aria-label="Show people at one stage">
                  {(["all", ...STAGES] as const).map((st) => {
                    const n = st === "all" ? leads.length : leads.filter((l) => l.stage === st).length;
                    return (
                      <button key={st} aria-pressed={filter === st} disabled={!n && filter !== st} onClick={() => setFilter(st)}>
                        {st === "all" ? "Everyone" : stageLabel(st)} <small>{n}</small>
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="actions">
                <button onClick={() => setAdding((a) => !a)}>{adding ? "Close" : "Add a person"}</button>
                <button title="Brings in everyone who left their email on your website" onClick={() => void sync()}>
                  Check for sign-ups
                </button>
                <button className="plain" disabled={!leads?.length} onClick={() => void exportCsv()}>
                  Save as spreadsheet
                </button>
              </div>
            </header>
            {adding && (
              <form className="lead-form" onSubmit={(e) => void add(e)}>
                <label>
                  <span>Email</span>
                  <input autoFocus type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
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
                  Save
                </button>
              </form>
            )}
            {leads === null ? null : leads.length === 0 ? (
              !adding && (
                <div className="blank">
                  <p>Nobody here yet</p>
                  <button className="primary" onClick={() => goTo("share")}>
                    Share your website
                  </button>
                </div>
              )
            ) : (
              <table className="people-list">
                <tbody>
                  {shown.map((l) => (
                    <tr key={l.id} aria-selected={l.id === openId} onClick={() => setOpenId(l.id)}>
                      <td>
                        <button className="plain" onClick={() => setOpenId(l.id)}>
                          {l.name || l.email}
                        </button>
                      </td>
                      <td className="quiet">{l.name ? l.email : ""}</td>
                      <td>
                        <span className="stage" data-stage={l.stage}>
                          {stageLabel(l.stage)}
                        </span>
                      </td>
                      <td className="quiet">{l.tags}</td>
                      <td className="quiet">{timeAgo(l.captured_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          {open && <LeadPanel key={open.id} lead={open} reload={load} close={() => setOpenId(null)} />}
        </div>
      )}
    </>
  );
}
