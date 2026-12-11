import { useCodeMode } from "../../nav";
import More from "../../components/More";
import { useCallback, useEffect, useState } from "react";
import { launchpadApi, type Counted, type DesignProfile } from "../../ipc/launchpad";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import { useStore } from "../../store";
import { Busy, List, ProviderNotice, Section, useJob } from "./common";
import { readableOn, roleList, splitUrls } from "./lib";

function Chips({ items, empty }: { items: Counted[]; empty: string }) {
  if (!items.length) return <p className="hint">{empty}</p>;
  return (
    <div className="lp-chips">
      {items.map((i) => (
        <span key={i.value} className="lp-chip">
          {i.value} <small>×{i.count}</small>
        </span>
      ))}
    </div>
  );
}

function Detail({ p, onChange }: { p: DesignProfile; onChange: () => Promise<void> }) {
  const { ask, fail, say } = useStore();
  const [instruction, setInstruction] = useState("");
  const job = useJob();
  const codeMode = useCodeMode((c) => c.on);
  const t = p.tokens;

  async function refine() {
    const r = await job.run((rid) => launchpadApi.refineProfile(p.id, instruction, rid));
    if (r) {
      setInstruction("");
      say("Design settings updated");
      await onChange();
    }
  }
  async function rename() {
    const name = await ask(`New name for "${p.name}"`, { input: true, confirmLabel: "Rename this look" });
    if (name?.trim()) await launchpadApi.renameProfile(p.id, name).then(onChange, fail);
  }
  async function remove() {
    if ((await ask(`Delete the look "${p.name}"? Landing pages that use it go back to the default look.`, { confirmLabel: "Delete this look" })) === null) return;
    await launchpadApi.deleteProfile(p.id).then(onChange, fail);
  }

  return (
    <div className="lp-card">
      <div className="lp-section-head">
        <h3>{p.name}</h3>
        <div className="actions">
          <button onClick={() => void rename()}>Rename</button>
          <button onClick={() => void remove()}>Delete this look</button>
        </div>
      </div>
      <h4 className="lp-h4">Colors</h4>
      <div className="lp-swatches">
        {t.colors.map((c) => (
          <div key={c.value} className="lp-swatch" style={{ background: c.value, color: readableOn(c.value) ?? "#000" }} title={`${c.value}, used ${c.count} times`}>
            {c.value}
            <small>×{c.count}</small>
          </div>
        ))}
        {!t.colors.length && <p className="hint">No colors were found in the site's style code.</p>}
      </div>
      {codeMode && (
      <More label="Technical details">
      <p className="hint">
        {roleList(t).map((r) => `${r.role}: ${r.color}`).join(" · ") || "No roles could be guessed."} {t.roles.note}
      </p>
      <h4 className="lp-h4">Fonts</h4>
      <Chips items={t.fonts} empty="No fonts were found." />
      {t.google_fonts.length > 0 && <p className="hint">Google Fonts linked: {t.google_fonts.join(", ")}</p>}
      <h4 className="lp-h4">Text sizes</h4>
      <Chips items={t.font_sizes} empty="None found." />
      <h4 className="lp-h4">Spacing between things</h4>
      <Chips items={t.spacing} empty="None found." />
      <h4 className="lp-h4">Corner roundness</h4>
      <div className="lp-chips">
        {t.radii.map((r) => (
          <span key={r.value} className="lp-chip">
            <span className="lp-radius" style={{ borderRadius: r.value }} /> {r.value} <small>×{r.count}</small>
          </span>
        ))}
        {!t.radii.length && <p className="hint">None found.</p>}
      </div>
      <h4 className="lp-h4">Shadows</h4>
      <Chips items={t.shadows} empty="None found." />
      {t.custom_properties.length > 0 && (
        <details>
          <summary>Technical details: the site's named style values ({t.custom_properties.length})</summary>
          <table>
            <tbody>
              {t.custom_properties.map((c) => (
                <tr key={c.name}>
                  <td>
                    <code>{c.name}</code>
                  </td>
                  <td>
                    <code>{c.value}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      </More>
      )}
      <h4 className="lp-h4">Design notes</h4>
      {p.notes ? <p className="lp-notes">{p.notes}</p> : <p className="hint">No notes: no AI key was available when this was analysed. Add one on the Keys page and refine again.</p>}
      <h4 className="lp-h4">Websites it came from</h4>
      <List items={p.sources.map((s) => s.title || s.final_url)} />
      <h4 className="lp-h4">Adjust it with words</h4>
      <div className="lp-inline">
        <input value={instruction} placeholder="For example: warmer colors and rounder corners" onChange={(e) => setInstruction(e.target.value)} />
        <button className="primary" disabled={job.busy || !instruction.trim()} onClick={() => void refine()}>
          Adjust the look
        </button>
        <Busy busy={job.busy} cancel={job.cancel} label="Adjusting… " />
      </div>
      <p className="hint">The AI changes the values, and StartIt checks they are valid colors, sizes and fonts before saving.</p>
    </div>
  );
}

export default function Moodboard() {
  const fail = useStore((s) => s.fail);
  const [profiles, setProfiles] = useState<DesignProfile[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [urls, setUrls] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const job = useJob();

  const load = useCallback(async () => {
    try {
      setProfiles(await launchpadApi.profiles());
    } catch (e) {
      fail(e);
    }
  }, [fail]);
  useEffect(() => void load(), [load]);

  async function analyze() {
    setWarnings([]);
    const r = await job.run((rid) => launchpadApi.analyzeSites(name, splitUrls(urls), rid));
    if (r) {
      setWarnings(r.warnings);
      setSelected(r.profile.id);
      setName("");
      setUrls("");
      await load();
    }
  }

  const current = profiles.find((p) => p.id === selected) ?? profiles[0] ?? null;
  const count = splitUrls(urls).length;

  return (
    <>
      <h2>Choose a look</h2>
      <HowTo
        id="moodboard"
        what={
          <>
            <Term k="moodboard">This page</Term> learns the look of websites you admire (colors, fonts, spacing) so your landing page can look similar. It reads the sites' real style code. It does not look at screenshots, so nothing is judged by eye.
          </>
        }
        steps={[
          "Paste the web addresses of up to 5 sites you like, one per line (for example https://example.com).",
          "Click “Read these websites”. Optionally give the result a name first.",
          <>Under “Saved looks” you can adjust it with words, for example “warmer colors and rounder corners”. Choose it as the <Term k="designprofile">design profile</Term> on the Landing page.</>,
        ]}
      />
      <ProviderNotice />
      <Section title="Sites to learn from">
        <div className="lp-form">
          <label>
            Name for this look (optional)
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="wide">
            Web addresses of sites you like, up to 5 (one per line)
            <textarea rows={4} value={urls} placeholder={"https://example.com\nhttps://another.example"} onChange={(e) => setUrls(e.target.value)} />
          </label>
        </div>
        <div className="actions lp-row">
          <button className="primary" disabled={job.busy || count === 0 || count > 5} onClick={() => void analyze()}>
            Read these websites
          </button>
          <Busy busy={job.busy} cancel={job.cancel} label="Reading the websites… " />
          {count > 5 && <span className="warn">At most 5 addresses.</span>}
        </div>
        {warnings.map((w) => (
          <p key={w} className="warn">
            {w}
          </p>
        ))}
      </Section>

      <Section title="Saved looks">
        {!profiles.length ? (
          <p className="hint">No look is saved yet. Paste a website address above and click “Read these websites”.</p>
        ) : (
          <>
            <div className="lp-chips">
              {profiles.map((p) => (
                <button key={p.id} className={`lp-chip ${p.id === current?.id ? "ok" : ""}`} onClick={() => setSelected(p.id)}>
                  {p.name}
                </button>
              ))}
            </div>
            {current && <Detail key={`${current.id}-${current.updated_at}`} p={current} onChange={load} />}
          </>
        )}
      </Section>
    </>
  );
}
