import More from "../../components/More";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import HowTo from "../../components/HowTo";
import { launchpadApi, type Testimonial, type Venture } from "../../ipc/launchpad";
import { goTo } from "../../nav";
import { useStore } from "../../store";
import { Section } from "./common";

const STATUS = { pending: "Waiting for your decision", approved: "Approved", rejected: "Not used" } as const;
const empty = { name: "", role: "", quote: "", consent: false };

export default function Testimonials({ venture }: { venture: Venture }) {
  const { fail, say, ask } = useStore();
  const [items, setItems] = useState<Testimonial[] | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [form, setForm] = useState(empty);
  const [busy, setBusy] = useState(false);
  const id = venture.id;
  const load = useCallback(() => launchpadApi.testimonials(id).then(setItems, fail), [id, fail]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    launchpadApi.landing(id).then((p) => setLink(p?.live_url ? `${p.live_url.replace(/\/$/, "")}/testimonial.html` : null), fail);
  }, [id, fail]);

  async function change(action: () => Promise<unknown>) {
    try {
      await action();
      await load();
    } catch (e) {
      fail(e);
    }
  }

  async function decide(t: Testimonial, status: Testimonial["status"]) {
    if (status === "approved" && t.source === "form") {
      const ok = await ask(`Anyone with your link can type any name. Approve only if you know ${t.name} really sent this. Their name will be shown on your page.`, { confirmLabel: "Yes, approve it" });
      if (ok === null) return;
    }
    await change(async () => {
      await launchpadApi.setTestimonialStatus(t.id, status);
      if (status === "approved" || t.status === "approved") say("Publish your landing page again to update the live page.");
    });
  }

  async function sync() {
    setBusy(true);
    await change(async () => {
      const r = await launchpadApi.syncTestimonials(id);
      const skipped = r.skipped.length ? `, ${r.skipped.length} skipped: ${r.skipped.join("; ")}` : "";
      say(`Brought in ${r.imported} new testimonial(s)${skipped}`);
    });
    setBusy(false);
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    await change(async () => {
      await launchpadApi.addTestimonial(id, form.name, form.role, form.quote, form.consent);
      setForm(empty);
    });
  }

  async function remove(t: Testimonial) {
    const ok = await ask(`Delete what ${t.name} said? This cannot be undone. If it is on your page, publish the page again to take it off.`, { confirmLabel: "Delete" });
    if (ok !== null) await change(() => launchpadApi.deleteTestimonial(t.id));
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link!);
      say("Link copied");
    } catch (e) {
      fail(e);
    }
  }

  return (
    <>
      <div className="lp-section-head">
        <h2>Kind words</h2>
        <div className="actions">
          <button disabled={busy || !link} onClick={() => void sync()}>
            {busy ? "Getting them…" : "Get new testimonials"}
          </button>
        </div>
      </div>
      <HowTo
        id="testimonials"
        what="A testimonial is a short, kind-but-honest note from someone who used what you offer. You decide which ones appear on your landing page; nothing shows without your approval."
        steps={[
          "Publish your landing page (or publish it again if you published it before this feature existed).",
          "Copy the link below and send it to people yourself, for example by email.",
          "Click “Get new testimonials” when they have answered.",
          "Click “Approve” on the ones you want, then publish the landing page again so they appear.",
        ]}
      />
      <Section title="Ask someone">
        {link ? (
          <>
            <p>
              <code>{link}</code>
            </p>
            <button onClick={() => void copyLink()}>Copy the link</button>
          </>
        ) : (
          <>
            <p className="hint">Your link appears here once your landing page is published.</p>
            <button className="primary" onClick={() => goTo("landing")}>
              Go to the Landing page
            </button>
          </>
        )}
      </Section>
      <More label="Add one you were given">
        <form className="lead-form" onSubmit={(e) => void add(e)}>
          <label>
            <span>Their words</span>
            <input required maxLength={600} value={form.quote} onChange={(e) => setForm({ ...form, quote: e.target.value })} />
          </label>
          <label>
            <span>Their name</span>
            <input required maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label>
            <span>Job or business (optional)</span>
            <input maxLength={100} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} />
          </label>
          <label className="check">
            <input type="checkbox" checked={form.consent} onChange={(e) => setForm({ ...form, consent: e.target.checked })} />
            <span>They said I may publish this</span>
          </label>
          <button type="submit" disabled={!form.consent}>
            Save testimonial
          </button>
        </form>
      </More>
      {items === null ? (
        <p className="hint">Loading…</p>
      ) : items.length === 0 ? (
        <p className="hint">No testimonials yet. Send your link to someone, or type in one you were given.</p>
      ) : (
        <ul className="lp-list">
          {items.map((t) => (
            <li key={t.id} className="testimonial">
              <blockquote>“{t.quote}”</blockquote>
              <p>
                {t.name}
                {t.role && `, ${t.role}`} · {t.source === "form" ? "sent through your link" : "added by you"} · <strong>{STATUS[t.status]}</strong>
              </p>
              <div className="actions">
                {t.status !== "approved" && (
                  <button className="primary" onClick={() => void decide(t, "approved")}>
                    Approve
                  </button>
                )}
                {t.status !== "rejected" && <button onClick={() => void decide(t, "rejected")}>Don’t use</button>}
                <button onClick={() => void remove(t)}>Delete</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
