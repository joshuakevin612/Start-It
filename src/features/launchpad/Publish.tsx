import { useCallback, useEffect, useState } from "react";
import { devopsApi } from "../../ipc/devops";
import { keysApi } from "../../ipc/keys";
import { launchpadApi, type LandingPage } from "../../ipc/launchpad";
import Term from "../../components/Term";
import { goTo } from "../../nav";
import { useStore } from "../../store";
import { useJob } from "./common";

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
      `Put your website online? Anyone can visit it. It goes into your Vercel account as “${project}”. ` +
        (hasBlob
          ? "Sign-ups stay private, only you can read them."
          : "StartIt also makes a private place there for sign-ups that only you can read."),
      { confirmLabel: "Publish" },
    );
    if (ok === null) return;
    const r = await job.run((rid) => launchpadApi.deployLanding(id, rid));
    if (!r) return;
    say(r.state === "READY" ? `Live at ${r.url}` : `Vercel is still working on it. If the link is not here in a minute, publish again.`);
    onDeployed();
  }

  return (
    <section className="publish">
      <button className="primary" disabled={!vercel || job.busy} onClick={() => void deploy()}>
        {job.busy ? "Publishing…" : page.live_url ? "Publish changes" : "Publish"}
      </button>
      {job.busy && <button className="plain" onClick={job.cancel}>Stop waiting</button>}
      {vercel === false && (
        <p className="hint">
          Publishing needs a free <Term k="vercel">Vercel</Term> account.{" "}
          <button className="link" onClick={() => goTo("keys")}>
            Connect Vercel
          </button>
        </p>
      )}
      {vercel && !hasBlob && <p className="hint">StartIt also makes a private place for sign-ups.</p>}
    </section>
  );
}
