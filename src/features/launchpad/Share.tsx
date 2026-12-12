import { useCallback, useEffect, useState } from "react";
import { launchpadApi, type Venture } from "../../ipc/launchpad";
import { goTo } from "../../nav";
import { useStore } from "../../store";
import More from "../../components/More";
import { Section } from "./common";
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
      say(r.imported ? `${r.imported} new sign-up(s)` : "No new sign-ups yet");
      await load();
    } catch (e) {
      fail(e);
    }
    setBusy(false);
  }

  const tools = (
    <>
        <More label="Write posts and emails to share it">
          <Signal venture={venture} />
        </More>
        <More label="This week and what to join">
          <Nightshift venture={venture} />
        </More>
    </>
  );
  if (url === undefined) return <p className="hint">Loading…</p>;
  if (url === null)
    return (
      <Section title="First, put your page online">
        <p>There is nothing to share yet. Once your page is online, its link appears here.</p>
        <button className="primary" onClick={() => goTo("landing")}>
          Go to your page
        </button>
        {tools}
      </Section>
    );
  return (
    <>
      <Section title="Your link">
        <p>
          <code>{url}</code>
        </p>
        <button onClick={() => void copy(url, "Link")}>Copy the link</button>
      </Section>
      <Section title="A message you can send">
        <p>{message}</p>
        <button onClick={() => void copy(message, "Message")}>Copy the message</button>
        <p className="hint">Send it yourself to people who really have this problem: friends of friends, a group you belong to, or customers you already know. Ten of the right people tell you more than a hundred strangers.</p>
      </Section>
      <Section title="Who signed up">
        <p>
          <b>{count}</b> {count === 1 ? "person has" : "people have"} left their email so far.
        </p>
        <button className="primary" disabled={busy} onClick={() => void sync()}>
          {busy ? "Checking…" : "Check for new sign-ups"}
        </button>
      </Section>
      {tools}
    </>
  );
}
