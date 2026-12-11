import More from "../../components/More";
import { useCodeMode } from "../../nav";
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
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import { goTo } from "../../nav";
import { useStore } from "../../store";
import Publish from "./Publish";
import { Busy, ProviderNotice, Section, StaleBanner, useJob } from "./common";
import { splitLines, timeAgo } from "./lib";

export default function Landing({ venture }: { venture: Venture }) {
  const codeMode = useCodeMode((c) => c.on);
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
  // The pop-up shadow around the preview takes the page's own accent colour, so it changes with every design.
  const previewShade = useMemo(() => {
    const accent = /--accent:\s*(#[0-9a-f]{3,8})/i.exec(html)?.[1];
    return accent ? ({ "--shade": accent, borderColor: accent } as React.CSSProperties) : undefined;
  }, [html]);
  const patch = (f: (d: LandingContent) => LandingContent) => setDraft((d) => (d ? f(structuredClone(d)) : d));

  async function generate() {
    if (page && (await ask("Write the page again from your latest brief? Your current text is not lost: it stays in the list of earlier versions, and you can bring it back.", { confirmLabel: "Write it again" })) === null) return;
    const r = await job.run((rid) => launchpadApi.generateLanding(id, profileId, rid));
    if (r) say("Your landing page is written");
    await load();
  }
  async function aiEdit() {
    if (!page) return;
    const r = await job.run((rid) => launchpadApi.editLanding(page.id, instruction, rid));
    if (r) {
      setInstruction("");
      say("Page changed as you asked");
    }
    await load();
  }
  async function saveDraft() {
    if (!page || !draft) return;
    await launchpadApi.saveLanding(page.id, draft).then(() => say("Your edits are saved"), fail);
    await load();
  }
  async function design(next: number | null) {
    setProfileId(next);
    if (page) await launchpadApi.setLandingDesign(page.id, next).then(load, fail);
  }
  async function restore(r: LandingRevision) {
    if (!page) return;
    if (dirty && (await ask("You have edits that are not saved. Replace them with this earlier version?", { confirmLabel: "Replace my edits" })) === null) return;
    await launchpadApi.restoreLanding(page.id, r.id).then(() => say("Earlier version brought back"), fail);
    await load();
  }

  const picker = (
    <label>
      Look of the page (from “Choose a look”)
      <select value={profileId ?? ""} onChange={(e) => void design(e.target.value ? Number(e.target.value) : null)}>
        <option value="">Standard look</option>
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
      <h2>Your web page</h2>
      <HowTo
        id="landing"
        what={
          <>
            A <Term k="landing">landing page</Term> is a one-page website that explains your idea and asks visitors for their email. The AI writes the words from your write-up (it is not allowed to invent testimonials, customer numbers, logos, awards or prices), and StartIt builds the page itself.
          </>
        }
        steps={[
          "Finish “Describe your idea” first. If you like, pick a look under “Choose a look”.",
          "Click “Write the landing page”. The preview appears below.",
          "To change wording yourself, open “Edit the words myself” and click “Save my edits”. Or type a request such as “make the headline shorter” and click “Make this change”.",
          <>When you like it, scroll to “Publish”. You need <Term k="vercel">Vercel</Term> connected on the Keys page first; StartIt sets up the private storage for sign-ups itself. Publishing puts the page on the public internet.</>,
        ]}
      />
      <StaleBanner items={brief?.stale ?? []} kind="landing" what="landing page" />
      <ProviderNotice />

      {!page ? (
        <Section title="Create the page">
          {!brief?.latest ? (
            <div className="empty-state">
              <p>Describe your idea first. The page is written from it.</p>
              <button className="primary" onClick={() => goTo("venture")}>
                Describe your idea
              </button>
            </div>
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
              Write it again
            </button>
            <Busy busy={job.busy} cancel={job.cancel} label="Working… " />
            <span className="hint">
              Updated {timeAgo(page.updated_at)} · {page.live_url ? `live at ${page.live_url}` : "not published yet"}
            </span>
          </div>
          <div className="lp-inline">
            <input value={instruction} placeholder="For example: make the headline shorter" onChange={(e) => setInstruction(e.target.value)} />
            <button className="primary" disabled={job.busy || dirty || !instruction.trim()} onClick={() => void aiEdit()}>
              Make this change
            </button>
          </div>
          {dirty && <p className="hint">You have edits that are not saved. Save them or undo them before asking for a change in words.</p>}

          <Section title="Preview" aside={<span className="hint">The sign-up form is switched off in this preview.</span>}>
            <iframe className="lp-preview" title="Landing page preview" sandbox="" srcDoc={html} style={previewShade} />
          </Section>

          <More label="Edit the words myself">
              <Section
                title="Words on the page"
                aside={
                  <div className="actions">
                    <button disabled={!dirty} onClick={() => setDraft(page.content)}>
                      Undo my edits
                    </button>
                    <button className="primary" disabled={!dirty} onClick={() => void saveDraft()}>
                      Save my edits
                    </button>
                  </div>
                }
              >
                {draft && <CopyForm d={draft} patch={patch} />}
              </Section>
          </More>

          <Publish page={page} onDeployed={() => void load()} />

          <More label="Earlier versions of the page">
          <Section title="Earlier versions of the page">
            <table>
              <tbody>
                {revisions.map((r, i) => (
                  <tr key={r.id}>
                    <td>{timeAgo(r.at)}</td>
                    <td>{r.instruction}</td>
                    <td>
                      <button disabled={i === 0 && !dirty} onClick={() => void restore(r)}>
                        {i === 0 ? "Current" : "Bring this back"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>
          </More>

          <More label="How the sign-up form works">
          <Section title="How the sign-up form works">
            <p className="hint">
              When a visitor fills in the form, their email (and name or message if you ask for them) is saved privately in your Vercel account, where only you can read it. Later you click “Check for new sign-ups” to bring them in.
            </p>
            {codeMode && (<details>
              <summary>Technical details</summary>
              <p className="hint">
                The form posts to <code>/api/lead</code>, a Vercel function that saves each submission as a file under <code>leads/</code> in a private Blob store. StartIt creates that store and connects it to the site when you publish; the function signs in with the short-lived token Vercel provides (or with a <code>BLOB_READ_WRITE_TOKEN</code> if you added one by hand). The site map and robots files use{" "}
                {page.live_url ? "the live address" : `https://${page.slug}.vercel.app, which is only a guess until the first publish`}.
              </p>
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
            </details>)}
          </Section>
          </More>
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
      {text("Short description shown in search results", d.meta_description, (x, v) => (x.meta_description = v), 2)}
      <fieldset className="lp-fieldset">
        <legend>Top of the page</legend>
        {text("Headline", d.hero.headline, (x, v) => (x.hero.headline = v))}
        {text("Subheadline", d.hero.subheadline, (x, v) => (x.hero.subheadline = v), 2)}
        {text("Text on the first button", d.hero.cta_label, (x, v) => (x.hero.cta_label = v))}
      </fieldset>
      {text("The problem you solve", d.problem, (x, v) => (x.problem = v), 3)}
      <fieldset className="lp-fieldset">
        <legend>Features (3 to 6)</legend>
        {d.features.map((f, i) => (
          <div key={i} className="lp-pair">
            {text(`Feature ${i + 1} title`, f.title, (x, v) => (x.features[i].title = v))}
            {text("Body", f.body, (x, v) => (x.features[i].body = v), 2)}
            <button disabled={d.features.length <= 3} onClick={() => patch((x) => (x.features.splice(i, 1), x))}>
              Remove this feature
            </button>
          </div>
        ))}
        <button disabled={d.features.length >= 6} onClick={() => patch((x) => (x.features.push({ title: "", body: "" }), x))}>
          Add a feature
        </button>
      </fieldset>
      <label>
        How it works (one step per line)
        <textarea rows={4} value={d.how_it_works.join("\n")} onChange={(e) => patch((x) => ((x.how_it_works = splitLines(e.target.value)), x))} />
      </label>
      <fieldset className="lp-fieldset">
        <legend>Common questions</legend>
        {d.faq.map((f, i) => (
          <div key={i} className="lp-pair">
            {text("Question", f.q, (x, v) => (x.faq[i].q = v))}
            {text("Answer", f.a, (x, v) => (x.faq[i].a = v), 2)}
            <button onClick={() => patch((x) => (x.faq.splice(i, 1), x))}>Remove this question</button>
          </div>
        ))}
        <button disabled={d.faq.length >= 8} onClick={() => patch((x) => (x.faq.push({ q: "", a: "" }), x))}>
          Add a question
        </button>
      </fieldset>
      <fieldset className="lp-fieldset">
        <legend>Sign-up</legend>
        {text("Closing headline", d.final_cta.headline, (x, v) => (x.final_cta.headline = v))}
        {text("Text on the closing button", d.final_cta.cta_label, (x, v) => (x.final_cta.cta_label = v))}
        {text("Text above the form", d.form.heading, (x, v) => (x.form.heading = v))}
        {text("Text on the send button", d.form.button_label, (x, v) => (x.form.button_label = v))}
        <label className="check">
          <input type="checkbox" checked={d.form.collect_name} onChange={(e) => patch((x) => ((x.form.collect_name = e.target.checked), x))} />
          Ask visitors for their name
        </label>
        <label className="check">
          <input type="checkbox" checked={d.form.collect_message} onChange={(e) => patch((x) => ((x.form.collect_message = e.target.checked), x))} />
          Ask visitors for a message
        </label>
      </fieldset>
    </div>
  );
}
