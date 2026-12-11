import { useCallback, useEffect, useState } from "react";
import { launchpadApi, type Lead, type Venture } from "../../ipc/launchpad";
import { useStore } from "../../store";
import { Section } from "./common";

export default function Leads({ venture }: { venture: Venture }) {
  const { fail, say } = useStore();
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const id = venture.id;
  const load = useCallback(() => launchpadApi.leads(id).then(setLeads, fail), [id, fail]);
  useEffect(() => void load(), [load]);

  async function exportCsv() {
    try {
      const path = await launchpadApi.exportLeads(id);
      if (path) say(`Exported to ${path}`);
    } catch (e) {
      fail(e);
    }
  }

  async function sync() {
    try {
      const r = await launchpadApi.syncLeads(id, true);
      const skipped = r.skipped.length ? `, ${r.skipped.length} skipped: ${r.skipped.join("; ")}` : "";
      say(`Imported ${r.imported} new lead(s), ${r.duplicates} already here, ${r.deleted} removed from Vercel${skipped}`);
      await load();
    } catch (e) {
      fail(e);
    }
  }

  return (
    <>
      <div className="lp-section-head">
        <h2>Leads</h2>
        <div className="actions">
          <button onClick={() => void load()}>Refresh</button>
          <button title="Download new submissions from the Blob store, then delete the copies there" onClick={() => void sync()}>
            Import from Vercel
          </button>
          <button disabled={!leads?.length} onClick={() => void exportCsv()}>
            Export CSV
          </button>
        </div>
      </div>
      <p className="hint">Only real submissions that have been imported into StartIt are listed here. Import downloads new submissions from your private Blob store and then deletes them there, so they live only on this computer.</p>
      {leads === null ? (
        <p className="hint">Loading…</p>
      ) : leads.length === 0 ? (
        <Section title="No leads yet">
          <p className="hint">
            Leads appear here after your landing page is deployed, a visitor submits its form, and the submission is imported from your Vercel Blob store. Publish the page and save its Blob token on the Landing page, then use Import from Vercel.
          </p>
        </Section>
      ) : (
        <>
          <p>{leads.length} lead(s)</p>
          <table>
            <thead>
              <tr>
                <th>Captured</th>
                <th>Email</th>
                <th>Name</th>
                <th>Message</th>
              </tr>
            </thead>
            <tbody>
              {leads.map((l) => (
                <tr key={l.id}>
                  <td>{new Date(l.captured_at).toLocaleString()}</td>
                  <td>{l.email}</td>
                  <td>{l.name}</td>
                  <td>{l.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  );
}
