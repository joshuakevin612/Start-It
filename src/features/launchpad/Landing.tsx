import { Monitor, Smartphone } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import HowTo from "../../components/HowTo";
import More from "../../components/More";
import { Segments } from "../../components/Tabs";
import Term from "../../components/Term";
import { launchpadApi, type BriefState, type DesignProfile, type LandingContent, type LandingRevision, type SiteFile, type Venture } from "../../ipc/launchpad";
import { goTo, useCodeMode } from "../../nav";
import { useStore } from "../../store";
import PageBar from "../journey/PageBar";
import Publish from "./Publish";
import SitePreview, { loadSite, useSites, type Device } from "./SitePreview";
import { Busy, ProviderNotice, StaleBanner, useJob } from "./common";
import { splitLines, timeAgo } from "./lib";

export default function Landing({ venture }: { venture: Venture }) {
  const codeMode = useCodeMode((c) => c.on);
  const { fail, say, ask } = useStore();
  // The last page read is shown at once, which also lets it travel here from Home.
  const site = useSites((x) => x.sites[venture.id]);
  const page = site?.page ?? null;
  const html = site?.html ?? "";
  const [device, setDevice] = useState<Device>("computer");
  const [brief, setBrief] = useState<BriefState | null>(null);
  const [profiles, setProfiles] = useState<DesignProfile[]>([]);
  const [revisions, setRevisions] = useState<LandingRevision[]>([]);
  const [files, setFiles] = useState<SiteFile[]>([]);
  const [draft, setDraft] = useState<LandingContent | null>(page?.content ?? null);
  const [profileId, setProfileId] = useState<number | null>(page?.design_profile_id ?? null);
  const [instruction, setInstruction] = useState("");
  const job = useJob();
  const id = venture.id;

  const load = useCallback(async () => {
    try {
      const [found, b, pr] = await Promise.all([loadSite(id), launchpadApi.brief(id), launchpadApi.profiles()]);
      const p = found?.page ?? null;
      setBrief(b);
      setProfiles(pr);
      setDraft(p?.content ?? null);
      setProfileId(p?.design_profile_id ?? null);
      if (p) {
        const [r, f] = await Promise.all([launchpadApi.landingRevisions(p.id), launchpadApi.landingFiles(p.id)]);
        setRevisions(r);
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
    if (page && (await ask("Write the website again from your latest write-up? The current version is kept under “Earlier versions”.", { confirmLabel: "Write it again" })) === null) return;
    const r = await job.run((rid) => launchpadApi.generateLanding(id, profileId, rid));
    if (r) say("Your website is written");
    await load();
  }
  async function aiEdit() {
    if (!page) return;
    const r = await job.run((rid) => launchpadApi.editLanding(page.id, instruction, rid));
    if (r) {
      setInstruction("");
      say("Changed");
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
    if (dirty && (await ask("You have edits that are not saved. Replace them with this earlier version?", { confirmLabel: "Replace my edits" })) === null) return;
    await launchpadApi.restoreLanding(page.id, r.id).then(() => say("Earlier version brought back"), fail);
    await load();
  }

  const picker = (
    <label className="look-pick">
      <span>Design</span>
      <select value={profileId ?? ""} onChange={(e) => void design(e.target.value ? Number(e.target.value) : null)}>
        <option value="">Standard</option>
        {profiles.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  );
  const help = (
    <HowTo
      id="landing"
      what={
        <>
          A one-page <Term k="landing">website</Term> that explains your idea and asks visitors for their email. The AI writes only from your write-up. It may not invent customer quotes, numbers or prices.
        </>
      }
      steps={["Ask for a change in your own words, or open “Edit the words”.", "Pick a design, or make one on the Design page.", <>Publish when you like it. That needs a <Term k="vercel">Vercel</Term> connection from the Keys page.</>]}
    />
  );

  if (site === undefined) return <PageBar title="Website" view="landing" />;

  if (!page)
    return (
      <>
        <PageBar title="Website" view="landing">
          {help}
        </PageBar>
        <div className={`panel site-new${job.busy ? " is-writing" : ""}`}>
          <div className="site-ghost" aria-hidden="true">
            <i /><i /><i /><i /><i /><i />
          </div>
          <div className="site-new-do">
            <ProviderNotice />
            {!brief ? null : !brief.latest ? (
              <>
                <h2>Your write-up comes first</h2>
                <button className="primary" onClick={() => goTo("venture")}>
                  Go to Idea
                </button>
              </>
            ) : (
              <>
                {picker}
                <button className="primary" disabled={job.busy} onClick={() => void generate()}>
                  Write my website
                </button>
                <Busy busy={job.busy} cancel={job.cancel} label="Writing" />
              </>
            )}
          </div>
        </div>
      </>
    );

  return (
    <>
      <PageBar title="Website" view="landing" note={page.live_url ? page.live_url.replace(/^https?:\/\//, "") : "Not published"}>
        <Segments
          role="radio"
          label="Preview size"
          value={device}
          onPick={setDevice}
          items={[
            { id: "computer", label: <><Monitor size={16} strokeWidth={1.6} aria-hidden="true" />Computer</> },
            { id: "phone", label: <><Smartphone size={16} strokeWidth={1.6} aria-hidden="true" />Phone</> },
          ]}
        />
        {help}
      </PageBar>
      <div className="studio">
        <SitePreview html={html} device={device} busy={job.busy} />
        <aside className="panel tools">
          <StaleBanner items={brief?.stale ?? []} kind="landing" what="website" />
          <ProviderNotice />
          <form className="lp-inline" onSubmit={(e) => (e.preventDefault(), void aiEdit())}>
            <label>
              <span>Ask for a change</span>
              <input value={instruction} placeholder="Make the headline shorter" onChange={(e) => setInstruction(e.target.value)} />
            </label>
            <button disabled={job.busy || dirty || !instruction.trim()}>Change it</button>
            <Busy busy={job.busy} cancel={job.cancel} label="Working" />
          </form>
          {dirty && <p className="hint">Save your own edits first.</p>}
          {picker}
          <Publish page={page} onDeployed={() => void load()} />
          <div className="tool-more">
            <More label="Edit the words">
              {draft && <CopyForm d={draft} patch={patch} />}
            </More>
            <More label="Earlier versions">
              <ul className="rows">
                {revisions.map((r, i) => (
                  <li key={r.id}>
                    <span>{r.instruction}</span>
                    <span className="quiet">{timeAgo(r.at)}</span>
                    <button className="plain" disabled={i === 0 && !dirty} onClick={() => void restore(r)}>
                      {i === 0 ? "Current" : "Bring back"}
                    </button>
                  </li>
                ))}
              </ul>
            </More>
            <More label="Start over">
              <button disabled={job.busy} onClick={() => void generate()}>
                Write it again
              </button>
            </More>
            {codeMode && (
              <More label="Technical details">
                <p className="hint">
                  The form posts to <code>/api/lead</code>, a Vercel function that saves each sign-up in a private Blob store. The site map uses {page.live_url ? "the live address" : `https://${page.slug}.vercel.app, a guess until the first publish`}.
                </p>
                <ul className="rows">
                  {files.map((f) => (
                    <li key={f.path}>
                      <code>{f.path}</code>
                      <span className="quiet">{f.bytes} bytes</span>
                    </li>
                  ))}
                </ul>
              </More>
            )}
          </div>
          {dirty && (
            <div className="save-bar">
              <span>Not saved</span>
              <button className="plain" onClick={() => setDraft(page.content)}>
                Undo
              </button>
              <button className="primary" onClick={() => void saveDraft()}>
                Save
              </button>
            </div>
          )}
        </aside>
      </div>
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
    <div className="copy-form">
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
