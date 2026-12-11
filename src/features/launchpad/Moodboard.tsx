import { useCallback, useEffect, useState } from "react";
import { launchpadApi, type Counted, type DesignProfile } from "../../ipc/launchpad";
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
  const t = p.tokens;

  async function refine() {
    const r = await job.run((rid) => launchpadApi.refineProfile(p.id, instruction, rid));
    if (r) {
      setInstruction("");
      say("Design tokens updated");
      await onChange();
    }
  }
  async function rename() {
    const name = await ask(`New name for "${p.name}"`, { input: true, confirmLabel: "Rename" });
    if (name?.trim()) await launchpadApi.renameProfile(p.id, name).then(onChange, fail);
  }
  async function remove() {
    if ((await ask(`Delete the design profile "${p.name}"? Landing pages that use it fall back to the default look.`, { confirmLabel: "Delete" })) === null) return;
    await launchpadApi.deleteProfile(p.id).then(onChange, fail);
  }

  return (
    <div className="lp-card">
      <div className="lp-section-head">
        <h3>{p.name}</h3>
        <div className="actions">
          <button onClick={() => void rename()}>Rename</button>
          <button onClick={() => void remove()}>Delete</button>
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
        {!t.colors.length && <p className="hint">No colors found in the readable CSS.</p>}
      </div>
      <p className="hint">
        {roleList(t).map((r) => `${r.role}: ${r.color}`).join(" · ") || "No roles could be guessed."} {t.roles.note}
      </p>
      <h4 className="lp-h4">Fonts</h4>
      <Chips items={t.fonts} empty="No font-family declarations found." />
      {t.google_fonts.length > 0 && <p className="hint">Google Fonts linked: {t.google_fonts.join(", ")}</p>}
      <h4 className="lp-h4">Font sizes</h4>
      <Chips items={t.font_sizes} empty="None found." />
      <h4 className="lp-h4">Spacing</h4>
      <Chips items={t.spacing} empty="None found." />
      <h4 className="lp-h4">Border radii</h4>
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
          <summary>CSS custom properties ({t.custom_properties.length})</summary>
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
      <h4 className="lp-h4">Design notes</h4>
      {p.notes ? <p className="lp-notes">{p.notes}</p> : <p className="hint">No notes: no model was available when this was analyzed.</p>}
      <h4 className="lp-h4">Sources</h4>
      <List items={p.sources.map((s) => `${s.final_url} · ${s.stylesheets_fetched} stylesheet(s) read${s.stylesheets_failed.length ? `, ${s.stylesheets_failed.length} failed` : ""}${s.title ? ` · "${s.title}"` : ""}`)} />
      <h4 className="lp-h4">Refine with words</h4>
      <div className="lp-inline">
        <input value={instruction} placeholder="For example: warmer colors and rounder corners" onChange={(e) => setInstruction(e.target.value)} />
        <button className="primary" disabled={job.busy || !instruction.trim()} onClick={() => void refine()}>
          Refine
        </button>
        <Busy busy={job.busy} cancel={job.cancel} label="Refining… " />
      </div>
      <p className="hint">The model changes the tokens; they are checked (valid colors, lengths, fonts) before they are saved.</p>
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
      <h2>Moodboard</h2>
      <p className="lp-notice">
        Analysis reads the sites' real CSS (inline styles and up to 10 linked stylesheets per page). Screenshots are not captured, so nothing is judged from how a page looks. Colors, fonts, sizes, spacing and radii are counted from the code; color roles are a heuristic guess.
      </p>
      <ProviderNotice />
      <Section title="Analyze reference sites">
        <div className="lp-form">
          <label>
            Profile name (optional)
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="wide">
            Web addresses, up to 5 (one per line)
            <textarea rows={4} value={urls} placeholder={"https://example.com\nhttps://another.example"} onChange={(e) => setUrls(e.target.value)} />
          </label>
        </div>
        <div className="actions lp-row">
          <button className="primary" disabled={job.busy || count === 0 || count > 5} onClick={() => void analyze()}>
            Analyze
          </button>
          <Busy busy={job.busy} cancel={job.cancel} label="Fetching and reading CSS… " />
          {count > 5 && <span className="warn">At most 5 addresses.</span>}
        </div>
        {warnings.map((w) => (
          <p key={w} className="warn">
            {w}
          </p>
        ))}
      </Section>

      <Section title="Design profiles">
        {!profiles.length ? (
          <p className="hint">No profiles yet. Analyze a site above to create one.</p>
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
