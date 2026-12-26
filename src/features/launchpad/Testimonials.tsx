import { useCallback, useEffect, useState, type FormEvent } from "react";
import HowTo from "../../components/HowTo";
import { launchpadApi, type Testimonial, type Venture } from "../../ipc/launchpad";
import { goTo } from "../../nav";
import { useStore } from "../../store";
import PageBar from "../journey/PageBar";

const STATUS = { pending: "Not decided yet", approved: "On your website", rejected: "Not used" } as const;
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
      const ok = await ask(`Anyone with your link can type any name. Show it only if you know ${t.name} really sent this. Their name will be shown on your page.`, { confirmLabel: "Yes, show it" });
      if (ok === null) return;
    }
    await change(async () => {
      await launchpadApi.setTestimonialStatus(t.id, status);
      if (status === "approved" || t.status === "approved") say("Publish your website again to update it.");
    });
  }

  async function sync() {
    setBusy(true);
    await change(async () => {
      const r = await launchpadApi.syncTestimonials(id);
      const skipped = r.skipped.length ? `, ${r.skipped.length} skipped: ${r.skipped.join("; ")}` : "";
      say(`${r.imported ? `${r.imported} new` : "Nothing new yet"}${skipped}`);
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
      <PageBar title="Customer quotes">
        <HowTo
          id="testimonials"
          what="What people who used your product say about it. You decide which ones show on your website."
          steps={["Copy your link and send it to someone.", "Click “Check for new ones” when they have answered.", "Pick the ones to show, then publish your website again."]}
        />
      </PageBar>
      <div className="split words">
        <section className="panel">
          <h2>Ask someone</h2>
          {link ? (
            <>
              <p className="link-small">{link.replace(/^https?:\/\//, "")}</p>
              <div className="actions">
                <button className="primary" onClick={() => void copyLink()}>Copy link</button>
                <button disabled={busy} onClick={() => void sync()}>
                  {busy ? "Checking…" : "Check for new ones"}
                </button>
              </div>
            </>
          ) : (
            <p className="hint">
              Your link appears once your website is published.{" "}
              <button className="link" onClick={() => goTo("landing")}>
                Go to Website
              </button>
            </p>
          )}
          <h3>Add one you were given</h3>
          <form className="lead-form" onSubmit={(e) => void add(e)}>
            <label className="wide">
              <span>Their words</span>
              <textarea required rows={3} maxLength={600} value={form.quote} onChange={(e) => setForm({ ...form, quote: e.target.value })} />
            </label>
            <label>
              <span>Their name</span>
              <input required maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label>
              <span>Job or business</span>
              <input maxLength={100} value={form.role} placeholder="Optional" onChange={(e) => setForm({ ...form, role: e.target.value })} />
            </label>
            <label className="check wide">
              <input type="checkbox" checked={form.consent} onChange={(e) => setForm({ ...form, consent: e.target.checked })} />
              <span>They said I may publish this</span>
            </label>
            <button type="submit" disabled={!form.consent}>
              Save
            </button>
          </form>
        </section>
        <section className="panel">
          {items === null ? null : items.length === 0 ? (
            <div className="blank">
              <p>No quotes yet</p>
            </div>
          ) : (
            items.map((t) => (
              <article key={t.id} className="testimonial" data-status={t.status}>
                <blockquote>{t.quote}</blockquote>
                <p>
                  {t.name}
                  {t.role && `, ${t.role}`}
                  <span className="quiet">
                    {" "}
                    · {t.source === "form" ? "sent through your link" : "added by you"} · {STATUS[t.status]}
                  </span>
                </p>
                <div className="actions">
                  {t.status !== "approved" && <button onClick={() => void decide(t, "approved")}>Show on my website</button>}
                  {t.status !== "rejected" && <button className="plain" onClick={() => void decide(t, "rejected")}>Don’t use</button>}
                  <button className="plain danger" onClick={() => void remove(t)}>Delete</button>
                </div>
              </article>
            ))
          )}
        </section>
      </div>
    </>
  );
}
