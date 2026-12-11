import { useCallback, useEffect, useState } from "react";
import { devopsApi } from "../../ipc/devops";
import { launchpadApi, type LandingPage } from "../../ipc/launchpad";
import { useStore } from "../../store";
import { Section, useJob } from "./common";

/** Deploys the landing page to Vercel and holds the Blob token its lead form writes with. */
export default function Publish({ page, onDeployed }: { page: LandingPage; onDeployed: () => void }) {
  const { fail, say, ask } = useStore();
  const [vercel, setVercel] = useState<boolean | null>(null);
  const [hasBlob, setHasBlob] = useState<boolean | null>(null);
  const [token, setToken] = useState("");
  const job = useJob();
  const id = page.venture_id;

  const load = useCallback(() => {
    // The connection is global; no workspace needs to be open for this check.
    devopsApi.vercel("").then((s) => setVercel(s.connected), fail);
    launchpadApi.blobTokenState(id).then(setHasBlob, fail);
  }, [id, fail]);
  useEffect(load, [load]);

  async function saveToken() {
    try {
      await launchpadApi.blobTokenSave(id, token);
      setToken("");
      say("Blob token saved in the system keychain");
      load();
    } catch (e) {
      fail(e);
    }
  }

  async function removeToken() {
    if ((await ask("Remove the saved Blob token? Lead import stops until you save it again.", { confirmLabel: "Remove" })) === null) return;
    try {
      await launchpadApi.blobTokenDelete(id);
      load();
    } catch (e) {
      fail(e);
    }
  }

  async function deploy() {
    const project = page.vercel_project ?? page.slug;
    const ok = await ask(
      `Publish this page to the public web as production on Vercel project "${project}"? The Blob token is set on that project as BLOB_READ_WRITE_TOKEN.`,
      { confirmLabel: "Publish" },
    );
    if (ok === null) return;
    const r = await job.run((rid) => launchpadApi.deployLanding(id, rid));
    if (!r) return;
    say(r.state === "READY" ? `Live at ${r.url}` : `Vercel is still building (${r.state}); follow it on the Deploy page`);
    onDeployed();
  }

  const ready = vercel && hasBlob;
  return (
    <Section title="Publish">
      {vercel === false && <p className="hint">Connect Vercel on the Deploy page (Forge mode) to publish from here.</p>}
      <p className="hint">
        Lead capture needs a <strong>private</strong> Vercel Blob store. Create one in your Vercel dashboard (Storage), then paste its read-write token here. It is kept in the system keychain and set on the Vercel project when you publish.
      </p>
      {hasBlob ? (
        <p>
          Blob token saved. <button onClick={() => void removeToken()}>Remove</button>
        </p>
      ) : (
        <div className="actions">
          <input type="password" placeholder="vercel_blob_rw_…" value={token} onChange={(e) => setToken(e.target.value)} aria-label="Blob read-write token" />
          <button disabled={!token.trim()} onClick={() => void saveToken()}>
            Save token
          </button>
        </div>
      )}
      <div className="actions">
        <button className="primary" disabled={!ready || job.busy} onClick={() => void deploy()}>
          {job.busy ? "Publishing…" : page.live_url ? "Publish again" : "Publish"}
        </button>
        {job.busy && <button onClick={job.cancel}>Stop waiting</button>}
      </div>
      {page.live_url && <p>Live at <code>{page.live_url}</code></p>}
    </Section>
  );
}
