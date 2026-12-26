import { useCodeMode } from "../../nav";
import More from "../../components/More";
import { useCallback, useEffect, useState } from "react";
import { launchpadApi, type Counted, type DesignProfile } from "../../ipc/launchpad";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import { useStore } from "../../store";
import PageBar from "../journey/PageBar";
import { Busy, ProviderNotice, useJob } from "./common";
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
      say("Design updated");
      await onChange();
    }
  }
  async function rename() {
    const name = await ask(`New name for "${p.name}"`, { input: true, confirmLabel: "Rename" });
    if (name?.trim()) await launchpadApi.renameProfile(p.id, name).then(onChange, fail);
  }
  async function remove() {
    if ((await ask(`Delete “${p.name}”? Websites that use it go back to the standard design.`, { confirmLabel: "Delete" })) === null) return;
    await launchpadApi.deleteProfile(p.id).then(onChange, fail);
  }

  return (
    <div className="look-detail">
      <header className="panel-head">
        <h2>{p.name}</h2>
        <div className="actions">
          <button className="plain" onClick={() => void rename()}>Rename</button>
          <button className="plain danger" onClick={() => void remove()}>Delete</button>
        </div>
      </header>
      <div className="lp-swatches">
        {t.colors.map((c) => (
          <div key={c.value} className="lp-swatch" style={{ background: c.value, color: readableOn(c.value) ?? "#000" }} title={`${c.value}, used ${c.count} times`}>
            {c.value}
          </div>
        ))}
        {!t.colors.length && <p className="hint">No colors were found on that website.</p>}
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
      {t.fonts.length > 0 && (
        <div className="look-fonts">
          {t.fonts.slice(0, 2).map((f) => (
            <p key={f.value} style={{ fontFamily: f.value }}>
              {f.value.split(",")[0].replace(/["']/g, "")}
            </p>
          ))}
        </div>
      )}
      <div className="lp-inline">
        <input aria-label="Adjust it with words" value={instruction} placeholder="Adjust it: warmer colors, rounder corners" onChange={(e) => setInstruction(e.target.value)} />
        <button className="primary" disabled={job.busy || !instruction.trim()} onClick={() => void refine()}>
          Adjust
        </button>
        <Busy busy={job.busy} cancel={job.cancel} label="Adjusting" />
      </div>
      {p.notes && <p className="lp-notes">{p.notes}</p>}
      <p className="hint">From {p.sources.map((s) => s.title || s.final_url).join(", ")}</p>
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
      <PageBar title="Design">
        <HowTo
          id="moodboard"
          what={
            <>
              <Term k="moodboard">This page</Term> reads the colors, fonts and spacing of websites you admire, so yours can look similar.
            </>
          }
          steps={["Paste up to 5 web addresses and click “Read these websites”.", "Adjust the result with words, such as “warmer colors”.", "Then choose it on the Website page."]}
        />
      </PageBar>
      <div className="split look">
        <section className="panel">
          <h2>Sites you like</h2>
          <ProviderNotice />
          <div className="field-stack">
            <label>
              <span>Web addresses</span>
              <textarea rows={3} value={urls} placeholder={"https://example.com\nOne per line, up to 5"} onChange={(e) => setUrls(e.target.value)} />
            </label>
            <label>
              <span>Name for this design</span>
              <input value={name} placeholder="Optional" onChange={(e) => setName(e.target.value)} />
            </label>
          </div>
          <div className="actions">
            <button className="primary" disabled={job.busy || count === 0 || count > 5} onClick={() => void analyze()}>
              Read these websites
            </button>
            <Busy busy={job.busy} cancel={job.cancel} label="Reading" />
            {count > 5 && <span className="warn">At most 5.</span>}
          </div>
          {warnings.map((w) => (
            <p key={w} className="warn">
              {w}
            </p>
          ))}
          {profiles.length > 0 && (
            <>
              <h3>Saved designs</h3>
              <div className="lp-chips looks">
                {profiles.map((p) => (
                  <button key={p.id} className="lp-chip" aria-pressed={p.id === current?.id} onClick={() => setSelected(p.id)}>
                    <span className="dots">
                      {p.tokens.colors.slice(0, 4).map((c) => (
                        <i key={c.value} style={{ background: c.value }} />
                      ))}
                    </span>
                    {p.name}
                  </button>
                ))}
              </div>
            </>
          )}
        </section>
        <section className="panel">{current ? <Detail key={`${current.id}-${current.updated_at}`} p={current} onChange={load} /> : <div className="blank"><p>Saved designs show up here</p></div>}</section>
      </div>
    </>
  );
}
