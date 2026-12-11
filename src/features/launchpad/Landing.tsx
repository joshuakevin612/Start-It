import { useCallback, useEffect, useMemo, useState } from "react";
import {
  launchpadApi,
  type BriefState,
  type DesignProfile,
  type LandingContent,
  type LandingPage,
  type LandingRevision,
  type SiteFile,
  type Venture,
} from "../../ipc/launchpad";
import { useStore } from "../../store";
import Publish from "./Publish";
import { Busy, ProviderNotice, Section, StaleBanner, useJob } from "./common";
import { splitLines, timeAgo } from "./lib";

export default function Landing({ venture }: { venture: Venture }) {
  const { fail, say, ask } = useStore();
  const [page, setPage] = useState<LandingPage | null>(null);
  const [brief, setBrief] = useState<BriefState | null>(null);
  const [profiles, setProfiles] = useState<DesignProfile[]>([]);
  const [revisions, setRevisions] = useState<LandingRevision[]>([]);
  const [files, setFiles] = useState<SiteFile[]>([]);
  const [draft, setDraft] = useState<LandingContent | null>(null);
  const [html, setHtml] = useState("");
  const [profileId, setProfileId] = useState<number | null>(null);
  const [instruction, setInstruction] = useState("");
  const job = useJob();
  const id = venture.id;

  const load = useCallback(async () => {
    try {
      const [p, b, pr] = await Promise.all([launchpadApi.landing(id), launchpadApi.brief(id), launchpadApi.profiles()]);
      setPage(p);
      setBrief(b);
      setProfiles(pr);
      setDraft(p?.content ?? null);
      setProfileId(p?.design_profile_id ?? null);
      if (p) {
        const [r, h, f] = await Promise.all([launchpadApi.landingRevisions(p.id), launchpadApi.landingPreview(p.id), launchpadApi.landingFiles(p.id)]);
        setRevisions(r);
        setHtml(h);
        setFiles(f);
      }
    } catch (e) {
      fail(e);
    }
  }, [id, fail]);
  useEffect(() => void load(), [load]);

  const dirty = useMemo(() => !!page && !!draft && JSON.stringify(page.content) !== JSON.stringify(draft), [page, draft]);
  const patch = (f: (d: LandingContent) => LandingContent) => setDraft((d) => (d ? f(structuredClone(d)) : d));

  async function generate() {
    if (page && (await ask("Write a new page from the latest brief? The current copy stays in the revision list.", { confirmLabel: "Regenerate" })) === null) return;
    const r = await job.run((rid) => launchpadApi.generateLanding(id, profileId, rid));
    if (r) say("Landing page written");
    await load();
  }
  async function aiEdit() {
    if (!page) return;
    const r = await job.run((rid) => launchpadApi.editLanding(page.id, instruction, rid));
    if (r) {
      setInstruction("");
      say("Page updated");
    }
    await load();
  }
  async function saveDraft() {
    if (!page || !draft) return;
    await launchpadApi.saveLanding(page.id, draft).then(() => say("Saved"), fail);
    await load();
  }
  async function design(next: number | null) {
    setProfileId(next);
    if (page) await launchpadApi.setLandingDesign(page.id, next).then(load, fail);
  }
  async function restore(r: LandingRevision) {
    if (!page) return;
    if (dirty && (await ask("Replace your unsaved edits with this revision?", { confirmLabel: "Restore" })) === null) return;
    await launchpadApi.restoreLanding(page.id, r.id).then(() => say("Revision restored"), fail);
    await load();
  }

  const picker = (
    <label>
      Design profile
      <select value={profileId ?? ""} onChange={(e) => void design(e.target.value ? Number(e.target.value) : null)}>
        <option value="">Default look</option>
        {profiles.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <>
      <h2>Landing page</h2>
      <p className="hint">
        The model writes the copy from your brief and may not invent testimonials, customer numbers, logos, awards or prices. The page itself is built by StartIt, not by the model.
      </p>
      <StaleBanner items={brief?.stale ?? []} kind="landing" what="landing page" />
      <ProviderNotice />

      {!page ? (
        <Section title="Create the page">
          {!brief?.latest ? (
            <p className="hint">Create a brief on the Venture page first.</p>
          ) : (
            <>
              <div className="lp-form">{picker}</div>
              <div className="actions lp-row">
                <button className="primary" disabled={job.busy} onClick={() => void generate()}>
                  Write the landing page
                </button>
                <Busy busy={job.busy} cancel={job.cancel} label="Writing… " />
              </div>
            </>
          )}
        </Section>
      ) : (
        <>
          <div className="lp-form">{picker}</div>
          <div className="actions lp-row">
            <button disabled={job.busy} onClick={() => void generate()}>
              Regenerate from the brief
            </button>
            <Busy busy={job.busy} cancel={job.cancel} label="Working… " />
            <span className="hint">
              Built on brief v{page.brief_version} · updated {timeAgo(page.updated_at)} · {page.live_url ? `live at ${page.live_url}` : "not deployed"}
            </span>
          </div>
          <div className="lp-inline">
            <input value={instruction} placeholder="Ask for a change, for example: make the headline shorter and add an FAQ about pricing" onChange={(e) => setInstruction(e.target.value)} />
            <button className="primary" disabled={job.busy || dirty || !instruction.trim()} onClick={() => void aiEdit()}>
              Apply
            </button>
          </div>
          {dirty && <p className="hint">Save or discard your direct edits before using an instruction.</p>}

          <div className="lp-split">
            <div>
              <Section
                title="Copy"
                aside={
                  <div className="actions">
                    <button disabled={!dirty} onClick={() => setDraft(page.content)}>
                      Discard
                    </button>
                    <button className="primary" disabled={!dirty} onClick={() => void saveDraft()}>
                      Save edits
                    </button>
                  </div>
                }
              >
                {draft && <CopyForm d={draft} patch={patch} />}
              </Section>
            </div>
            <div>
              <Section title="Preview" aside={<span className="hint">the saved page; scripts and form submission are off in this preview</span>}>
                <iframe className="lp-preview" title="Landing page preview" sandbox="" srcDoc={html} />
              </Section>
            </div>
          </div>

          <Section title="Revisions">
            <table>
              <tbody>
                {revisions.map((r, i) => (
                  <tr key={r.id}>
                    <td>{timeAgo(r.at)}</td>
                    <td>{r.instruction}</td>
                    <td>
                      <button disabled={i === 0 && !dirty} onClick={() => void restore(r)}>
                        {i === 0 ? "Current" : "Restore"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          <Publish page={page} onDeployed={() => void load()} />

          <Section title="Files and lead capture">
            <table>
              <tbody>
                {files.map((f) => (
                  <tr key={f.path}>
                    <td>
                      <code>{f.path}</code>
                    </td>
                    <td>{f.bytes} bytes</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="hint">
              The form posts to <code>/api/lead</code>, a Vercel function that saves each submission (email, name, message, time) as a JSON file in a private Vercel Blob store under <code>leads/</code>. It needs a private Blob store connected to the site, with its token as <code>BLOB_READ_WRITE_TOKEN</code>. It stores no IP address or browser data, and drops submissions that fill the hidden spam field. Sitemap and robots addresses use{" "}
              {page.live_url ? "the live URL" : `https://${page.slug}.vercel.app, which is a guess until the first deployment`}.
            </p>
          </Section>
        </>
      )}
    </>
  );
}

function CopyForm({ d, patch }: { d: LandingContent; patch: (f: (d: LandingContent) => LandingContent) => void }) {
  const text = (label: string, value: string, set: (d: LandingContent, v: string) => void, rows = 0) => (
    <label>
      {label}
      {rows ? (
        <textarea rows={rows} value={value} onChange={(e) => patch((x) => (set(x, e.target.value), x))} />
      ) : (
        <input value={value} onChange={(e) => patch((x) => (set(x, e.target.value), x))} />
      )}
    </label>
  );
  return (
    <div className="lp-fieldset" style={{ border: "none", padding: 0 }}>
      {text("Page title", d.title, (x, v) => (x.title = v))}
      {text("Meta description", d.meta_description, (x, v) => (x.meta_description = v), 2)}
      <fieldset className="lp-fieldset">
        <legend>Hero</legend>
        {text("Headline", d.hero.headline, (x, v) => (x.hero.headline = v))}
        {text("Subheadline", d.hero.subheadline, (x, v) => (x.hero.subheadline = v), 2)}
        {text("Button", d.hero.cta_label, (x, v) => (x.hero.cta_label = v))}
      </fieldset>
      {text("Problem", d.problem, (x, v) => (x.problem = v), 3)}
      <fieldset className="lp-fieldset">
        <legend>Features (3 to 6)</legend>
        {d.features.map((f, i) => (
          <div key={i} className="lp-pair">
            {text(`Feature ${i + 1} title`, f.title, (x, v) => (x.features[i].title = v))}
            {text("Body", f.body, (x, v) => (x.features[i].body = v), 2)}
            <button disabled={d.features.length <= 3} onClick={() => patch((x) => (x.features.splice(i, 1), x))}>
              Remove feature
            </button>
          </div>
        ))}
        <button disabled={d.features.length >= 6} onClick={() => patch((x) => (x.features.push({ title: "", body: "" }), x))}>
          Add feature
        </button>
      </fieldset>
      <label>
        How it works (one step per line)
        <textarea rows={4} value={d.how_it_works.join("\n")} onChange={(e) => patch((x) => ((x.how_it_works = splitLines(e.target.value)), x))} />
      </label>
      <fieldset className="lp-fieldset">
        <legend>FAQ</legend>
        {d.faq.map((f, i) => (
          <div key={i} className="lp-pair">
            {text("Question", f.q, (x, v) => (x.faq[i].q = v))}
            {text("Answer", f.a, (x, v) => (x.faq[i].a = v), 2)}
            <button onClick={() => patch((x) => (x.faq.splice(i, 1), x))}>Remove question</button>
          </div>
        ))}
        <button disabled={d.faq.length >= 8} onClick={() => patch((x) => (x.faq.push({ q: "", a: "" }), x))}>
          Add question
        </button>
      </fieldset>
      <fieldset className="lp-fieldset">
        <legend>Sign-up</legend>
        {text("Closing headline", d.final_cta.headline, (x, v) => (x.final_cta.headline = v))}
        {text("Top button", d.final_cta.cta_label, (x, v) => (x.final_cta.cta_label = v))}
        {text("Form text", d.form.heading, (x, v) => (x.form.heading = v))}
        {text("Submit button", d.form.button_label, (x, v) => (x.form.button_label = v))}
        <label className="check">
          <input type="checkbox" checked={d.form.collect_name} onChange={(e) => patch((x) => ((x.form.collect_name = e.target.checked), x))} />
          Ask for a name
        </label>
        <label className="check">
          <input type="checkbox" checked={d.form.collect_message} onChange={(e) => patch((x) => ((x.form.collect_message = e.target.checked), x))} />
          Ask for a message
        </label>
      </fieldset>
    </div>
  );
}
