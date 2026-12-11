import { useState } from "react";
import ErrorLine from "../../components/ErrorLine";
import HowTo from "../../components/HowTo";
import Term from "../../components/Term";
import KeysLink from "../KeysLink";
import { goTo } from "../../nav";
import { devopsApi, type Candidate, type Post } from "../../ipc/devops";
import { useStore } from "../../store";
import { copy, useAct, usePoll } from "./hooks";
import { ago, fromLocalInput, toLocalInput, when } from "./lib";

const LIMIT = 3000;
const STATUS: Record<string, string> = { draft: "Draft", approved: "Approved", publishing: "Publishing now", failed: "Failed", published: "Published", rejected: "Thrown away" };

export default function Shiplog({ workspaceId }: { workspaceId: string }) {
  const { say, fail, ask } = useStore();
  const { data, reload } = usePoll(() => devopsApi.shiplog(workspaceId), 5000);
  const act = useAct(reload);
  const [picked, setPicked] = useState<string[]>([]);
  const [request, setRequest] = useState<string | null>(null);

  if (!data) return <p className="hint">Loading…</p>;
  const toggle = (hash: string) => setPicked((p) => (p.includes(hash) ? p.filter((h) => h !== hash) : [...p, hash]));
  const open = data.posts.filter((p) => ["draft", "approved", "publishing", "failed"].includes(p.status));
  const history = data.posts.filter((p) => ["published", "rejected"].includes(p.status));

  async function generate() {
    const id = crypto.randomUUID();
    setRequest(id);
    try {
      await devopsApi.generatePost(workspaceId, picked, id);
      setPicked([]);
      say("Draft written. Read it under “Posts waiting” before you approve it.");
      await reload();
    } catch (e) {
      fail(e);
    } finally {
      setRequest(null);
    }
  }

  return (
    <>
      <h2>Shiplog</h2>
      <HowTo
        id="shiplog"
        what={
          <>
            <Term k="shiplog">Shiplog</Term> turns the versions of your project you saved (<Term k="commit">commits</Term>) into a post for LinkedIn about what you built. An AI writes the draft; nothing is posted until you approve it.
          </>
        }
        steps={[
          "Under “Saved versions to write about”, tick the versions you want the post to cover (“Select the suggested ones” picks good ones for you).",
          "Click “Write a post from…”. The AI drafts it. It is told not to invent numbers, users or results.",
          "Under “Posts waiting”, read the draft and fix anything you like, then click Approve.",
          "Click “Publish now” (needs LinkedIn connected on the Keys page), or pick a time and click “Publish at this time”. You can also copy the text and post it yourself.",
        ]}
      />

      <h2>LinkedIn</h2>
      {data.linkedin_connected ? (
        <div className="dv-row">
          <span className="ok">Connected ✓</span>
          <button onClick={() => goTo("keys")}>Change this on the Keys page</button>
        </div>
      ) : (
        <KeysLink what="Your LinkedIn connection">
          Without LinkedIn connected you can still write posts here, copy the text and post it yourself.
        </KeysLink>
      )}

      <h2>Saved versions to write about</h2>
      {!data.is_repo ? (
        <p className="hint">No version of this project has been saved yet. Save one on the Git page first: Shiplog writes about what you saved.</p>
      ) : data.candidates.length === 0 ? (
        <p className="hint">Every recent saved version is already part of a post.</p>
      ) : (
        <>
          <div className="dv-row">
            <button className="primary" disabled={picked.length === 0 || picked.length > 15 || !!request} onClick={() => void generate()}>
              Write a post from {picked.length} saved version{picked.length === 1 ? "" : "s"}
            </button>
            {request && (
              <>
                <button onClick={() => void devopsApi.cancelRequest(request)}>Stop writing</button>
                <span role="status">Writing…</span>
              </>
            )}
            <button onClick={() => setPicked(data.candidates.filter((c) => c.relevant).slice(0, 15).map((c) => c.hash))}>Select the suggested ones</button>
            <button onClick={() => setPicked([])} disabled={picked.length === 0}>
              Untick all
            </button>
          </div>
          <ul className="dv-commits">
            {data.candidates.map((c) => (
              <CandidateRow key={c.hash} c={c} checked={picked.includes(c.hash)} toggle={() => toggle(c.hash)} />
            ))}
          </ul>
        </>
      )}

      <h2>Posts waiting</h2>
      <p className="hint">Scheduled posts are published while StartIt is running, even in the tray. The Emergency stop button holds all scheduled posts.</p>
      {open.length === 0 && <p className="hint">No post is waiting. Tick some saved versions above and click “Write a post from…”.</p>}
      {open.map((p) => (
        <PostCard key={p.id} post={p} workspaceId={workspaceId} act={act} connected={data.linkedin_connected} ask={ask} />
      ))}

      <h2>History</h2>
      {history.length === 0 ? (
        <p className="hint">Nothing has been published yet. Published and refused posts are listed here.</p>
      ) : (
        history.map((p) => (
          <section key={p.id} className="dv-post">
            <div className="hint">
              <span className={`dv-badge ${p.status === "published" ? "" : "warn"}`}>{STATUS[p.status] ?? p.status}</span>{" "}
              {p.published_at ? `${when(p.published_at)}` : when(p.created_at)}
              {p.external_url && (
                <>
                  {" "}
                  · {p.external_url}{" "}
                  <button className="link" onClick={() => void copy(p.external_url!, say)}>
                    Copy link
                  </button>
                </>
              )}
            </div>
            <p className="dv-body">{p.body}</p>
            <div className="actions">
              <button onClick={() => void copy(p.body, say)}>Copy the text</button>
              {p.status === "rejected" && <button onClick={() => void act(() => devopsApi.deletePost(workspaceId, p.id))}>Delete this post</button>}
            </div>
          </section>
        ))
      )}
    </>
  );
}

function CandidateRow({ c, checked, toggle }: { c: Candidate; checked: boolean; toggle: () => void }) {
  return (
    <li className={c.relevant ? "" : "dv-skip"}>
      <label className="check">
        <input type="checkbox" checked={checked} onChange={toggle} />
        <code>{c.short}</code> {c.subject}
      </label>
      <span className="hint">
        {c.author}, {ago(c.at * 1000)} · {c.relevant ? `good to write about: ${c.reason}` : `probably not worth a post: ${c.reason}`}
      </span>
    </li>
  );
}

type Act = (action: () => Promise<unknown>) => Promise<boolean>;

function PostCard({ post, workspaceId, act, connected, ask }: { post: Post; workspaceId: string; act: Act; connected: boolean; ask: ReturnType<typeof useStore.getState>["ask"] }) {
  const { say } = useStore();
  const [body, setBody] = useState(post.body);
  const [when_, setWhen] = useState(toLocalInput(post.scheduled_at ?? Date.now() + 3_600_000));
  const dirty = body !== post.body;
  const editable = ["draft", "approved", "failed"].includes(post.status);

  async function publish() {
    const ok = await ask("This puts the post on your LinkedIn profile, where anyone can see it. StartIt cannot take it back; you would have to delete it on LinkedIn yourself. Publish it now?", { confirmLabel: "Publish to LinkedIn" });
    if (ok !== null && (await act(() => devopsApi.publishPost(workspaceId, post.id)))) say("Published to LinkedIn");
  }

  async function postedByHand() {
    const url = await ask("Paste the web address of the post you published yourself, so StartIt can record it.", { input: true, confirmLabel: "Record it as posted" });
    if (url) await act(() => devopsApi.markPosted(workspaceId, post.id, url));
  }

  return (
    <section className="dv-post">
      <div className="hint">
        <span className={`dv-badge ${post.status === "failed" ? "warn" : ""}`}>{STATUS[post.status] ?? post.status}</span> from {post.commits.length} saved version
        {post.commits.length === 1 ? "" : "s"} · {post.model ? `drafted by ${post.model}` : "written by you"} · {ago(post.created_at)}
        {post.scheduled_at && <> · scheduled for {when(post.scheduled_at)}</>}
      </div>
      {post.error && (
        <p className="warn">
          <ErrorLine error={post.error} />
        </p>
      )}
      <textarea aria-label="Post text" rows={8} value={body} disabled={!editable} onChange={(e) => setBody(e.target.value)} />
      <div className={body.length > LIMIT ? "warn" : "hint"}>
        {body.length} of {LIMIT} letters allowed
      </div>
      <div className="dv-actions">
        {dirty && (
          <button
            onClick={() => void act(() => devopsApi.editPost(workspaceId, post.id, body))}
            title={post.status === "approved" ? "Changing the text removes your approval, so you can check it again" : ""}
          >
            Save my changes{post.status === "approved" ? " (needs approving again)" : ""}
          </button>
        )}
        {(post.status === "draft" || post.status === "failed") && (
          <button className="primary" disabled={dirty || body.length > LIMIT} onClick={() => void act(() => devopsApi.approvePost(workspaceId, post.id))}>
            {post.status === "failed" ? "Approve again" : "Approve this post"}
          </button>
        )}
        {post.status === "approved" && !dirty && (
          <>
            <button className="primary" disabled={!connected} title={connected ? "" : "Connect LinkedIn first (see above)"} onClick={() => void publish()}>
              Publish now to LinkedIn
            </button>
            <input
              type="datetime-local"
              aria-label="Day and time to publish"
              value={when_}
              onChange={(e) => setWhen(e.target.value)}
              style={{ width: "auto" }}
            />
            <button
              disabled={!connected || fromLocalInput(when_) === null}
              onClick={() => void act(() => devopsApi.schedulePost(workspaceId, post.id, fromLocalInput(when_)))}
            >
              Publish at this time
            </button>
            {post.scheduled_at && <button onClick={() => void act(() => devopsApi.schedulePost(workspaceId, post.id, null))}>Cancel the schedule</button>}
          </>
        )}
        {(post.status === "approved" || post.status === "failed") && <button onClick={() => void postedByHand()}>I posted it myself</button>}
        <button onClick={() => void copy(body, say)}>Copy the text</button>
        {post.status !== "publishing" && post.status !== "approved" && (
          <button onClick={() => void act(() => devopsApi.deletePost(workspaceId, post.id))}>Delete this post</button>
        )}
        {post.status !== "publishing" && post.status !== "failed" && (
          <button onClick={() => void act(() => devopsApi.rejectPost(workspaceId, post.id))}>Throw this draft away</button>
        )}
      </div>
    </section>
  );
}
