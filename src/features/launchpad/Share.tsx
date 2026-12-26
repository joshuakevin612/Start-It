import { Copy } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { launchpadApi, type Venture } from "../../ipc/launchpad";
import { goTo } from "../../nav";
import { useStore } from "../../store";
import Tabs from "../../components/Tabs";
import PageBar from "../journey/PageBar";
import { Nightshift, Signal } from "./Growth";

export default function Share({ venture }: { venture: Venture }) {
  const { fail, say } = useStore();
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const id = venture.id;
  const load = useCallback(async () => {
    try {
      const [page, leads] = await Promise.all([launchpadApi.landing(id), launchpadApi.leads(id)]);
      setUrl(page?.live_url ?? null);
      setCount(leads.filter((l) => l.source === "landing").length);
    } catch (e) {
      fail(e);
    }
  }, [id, fail]);
  useEffect(() => void load(), [load]);

  const message = url ? `Hi! I am working on an idea and would love your honest view. Have a look, and leave your email if it is useful to you: ${url}` : "";

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      say(`${what} copied`);
    } catch (e) {
      fail(e);
    }
  }

  async function sync() {
    setBusy(true);
    try {
      const r = await launchpadApi.syncLeads(id, true);
      say(r.imported ? `${r.imported} new sign-up${r.imported === 1 ? "" : "s"}` : "No new sign-ups yet");
      await load();
    } catch (e) {
      fail(e);
    }
    setBusy(false);
  }

  const extras = (
    <section className="panel">
      <Tabs
        label="Ways to share"
        tabs={[
          { id: "write", label: "Write a post", body: <Signal venture={venture} /> },
          { id: "week", label: "This week", body: <Nightshift venture={venture} /> },
        ]}
      />
    </section>
  );
  if (url === undefined) return <PageBar title="Share" view="share" />;
  return (
    <>
      <PageBar title="Share" view="share" />
      <div className="split share">
        {url === null ? (
          <section className="panel blank">
            <p>Your link appears here once your website is published.</p>
            <button className="primary" onClick={() => goTo("landing")}>
              Go to Website
            </button>
          </section>
        ) : (
          <section className="panel link-panel">
            <span className="quiet">Your link</span>
            <p className="link-big">{url.replace(/^https?:\/\//, "")}</p>
            <button className="primary" onClick={() => void copy(url, "Link")}>
              <Copy size={16} strokeWidth={1.6} aria-hidden="true" />
              Copy link
            </button>
            <div className="link-msg">
              <p>{message}</p>
              <button onClick={() => void copy(message, "Message")}>Copy message</button>
            </div>
            <div className="link-count">
              <span className="score-m">{count}</span>
              <span>signed up</span>
              <button disabled={busy} onClick={() => void sync()}>
                {busy ? "Checking…" : "Check for sign-ups"}
              </button>
            </div>
          </section>
        )}
        {extras}
      </div>
    </>
  );
}
