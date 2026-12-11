import { useCallback, useEffect, useState } from "react";
import { devopsApi } from "../../ipc/devops";
import { keysApi } from "../../ipc/keys";
import { launchpadApi, type LandingPage } from "../../ipc/launchpad";
import Term from "../../components/Term";
import KeysLink from "../KeysLink";
import { useStore } from "../../store";
import { Section, useJob } from "./common";

/** Deploys the landing page to Vercel. The first time, StartIt also creates the private storage its lead form writes to. */
export default function Publish({ page, onDeployed }: { page: LandingPage; onDeployed: () => void }) {
  const { fail, say, ask } = useStore();
  const [vercel, setVercel] = useState<boolean | null>(null);
  const [hasBlob, setHasBlob] = useState<boolean | null>(null);
  const job = useJob();
  const id = page.venture_id;

  const load = useCallback(() => {
    // The connection is global; no workspace needs to be open for this check.
    devopsApi.vercel("").then((s) => setVercel(s.connected), fail);
    keysApi.blobStatus(id).then((k) => setHasBlob(k.connected), fail);
  }, [id, fail]);
  useEffect(load, [load]);

  async function deploy() {
    const project = page.vercel_project ?? page.slug;
    const ok = await ask(
      `This puts your page on the public internet, where anyone can visit it, using your Vercel account (website name "${project}"). ` +
        (hasBlob
          ? "Sign-ups keep going to the private storage space StartIt already set up for you. "
          : "It also creates a private storage space for sign-ups in your Vercel account, where only you can read the emails visitors leave. ") +
        "Publish it now?",
      { confirmLabel: "Publish to the internet" },
    );
    if (ok === null) return;
    const r = await job.run((rid) => launchpadApi.deployLanding(id, rid));
    if (!r) return;
    say(r.state === "READY" ? `Live at ${r.url}` : `Vercel is still building your page. Come back in a minute and publish again if the link does not appear.`);
    onDeployed();
  }

  const ready = !!vercel;
  return (
    <Section title="Publish">
      <p className="hint">
        Publishing needs your <Term k="vercel">Vercel</Term> connection from the Keys page. The first time, StartIt also creates a
        private storage space in your Vercel account for the emails visitors leave. You do not have to set
        that up yourself. Publishing puts the page on the public internet.
      </p>
      <p>
        Vercel: {vercel ? <span className="ok">connected ✓</span> : <span className="warn">not added yet</span>}. Sign-up storage:{" "}
        {hasBlob ? <span className="ok">set up ✓</span> : <span className="hint">StartIt creates it when you publish</span>}.
      </p>
      {!vercel && <KeysLink what="What publishing needs">Add your Vercel connection so you can publish.</KeysLink>}
      <div className="actions">
        <button className="primary" disabled={!ready || job.busy} onClick={() => void deploy()}>
          {job.busy ? "Publishing…" : page.live_url ? "Publish the page again" : "Publish the page"}
        </button>
        {job.busy && <button onClick={job.cancel}>Stop waiting</button>}
      </div>
      {page.live_url && <p>Your page is live at <code>{page.live_url}</code></p>}
    </Section>
  );
}
