import { useState } from "react";
import { devopsApi, type Candidate, type Post } from "../../ipc/devops";
import { useStore } from "../../store";
import { copy, useAct, usePoll } from "./hooks";
import { ago, fromLocalInput, toLocalInput, when } from "./lib";

const LIMIT = 3000;

export default function Shiplog({ workspaceId }: { workspaceId: string }) {
  const { say, fail, ask } = useStore();
  const { data, reload } = usePoll(() => devopsApi.shiplog(workspaceId), 5000);
  const act = useAct(reload);
  const [picked, setPicked] = useState<string[]>([]);
  const [request, setRequest] = useState<string | null>(null);
  const [token, setToken] = useState("");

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
      say("Draft written; review it below before approving");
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
      <p className="hint">
        Turn your commits into a LinkedIn post. A model drafts it from the commit messages, the files changed and a small
        excerpt of each change (secrets replaced); it is told not to invent numbers, users or results. Nothing is posted until
        you approve it.
      </p>

      <h2>LinkedIn</h2>
      {data.linkedin_connected ? (
        <div className="dv-row">
          <span className="ok">Connected</span>
          <button onClick={() => void act(() => devopsApi.linkedinDisconnect()).then(() => say("LinkedIn token deleted"))}>Disconnect and delete token</button>
        </div>
      ) : (
        <>
          <p className="hint">
            To publish from StartIt, paste a LinkedIn access token that has the openid, profile and w_member_social scopes
            (from an app you create at linkedin.com/developers with the "Share on LinkedIn" and "Sign In with LinkedIn using
            OpenID Connect" products). It is checked with LinkedIn, kept in the Windows Credential Manager and never shown again.
            Without it you can still copy the text and mark the post as posted by hand.
          </p>
          <form
            className="agent-form"
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                const name = await devopsApi.linkedinConnect(token);
                setToken("");
                say(`Connected to LinkedIn as ${name}`);
              });
            }}
          >
            <label className="wide">
              Access token
              <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
            </label>
            <button className="primary" disabled={!token.trim()}>
              Connect
            </button>
          </form>
        </>
      )}

      <h2>Commits to write about</h2>
      {!data.is_repo ? (
        <p className="hint">This folder has no commits yet.</p>
      ) : data.candidates.length === 0 ? (
        <p className="hint">Every recent commit is already part of a post.</p>
      ) : (
        <>
          <div className="dv-row">
            <button className="primary" disabled={picked.length === 0 || picked.length > 15 || !!request} onClick={() => void generate()}>
              Write a post from {picked.length} commit{picked.length === 1 ? "" : "s"}
            </button>
            {request && (
              <>
                <button onClick={() => void devopsApi.cancelRequest(request)}>Cancel</button>
                <span role="status">Writing…</span>
              </>
            )}
            <button onClick={() => setPicked(data.candidates.filter((c) => c.relevant).slice(0, 15).map((c) => c.hash))}>Select suggested</button>
            <button onClick={() => setPicked([])} disabled={picked.length === 0}>
              Clear
            </button>
          </div>
          <ul className="dv-commits">
            {data.candidates.map((c) => (
              <CandidateRow key={c.hash} c={c} checked={picked.includes(c.hash)} toggle={() => toggle(c.hash)} />
            ))}
          </ul>
        </>
      )}

      <h2>Queue</h2>
      <p className="hint">Scheduled posts are published only while StartIt is open. Emergency stop holds all scheduled posts.</p>
      {open.length === 0 && <p className="hint">No posts waiting.</p>}
      {open.map((p) => (
        <PostCard key={p.id} post={p} workspaceId={workspaceId} act={act} connected={data.linkedin_connected} ask={ask} />
      ))}

      <h2>History</h2>
      {history.length === 0 ? (
        <p className="hint">Nothing published yet.</p>
      ) : (
        history.map((p) => (
          <section key={p.id} className="dv-post">
            <div className="hint">
              <span className={`dv-badge ${p.status === "published" ? "" : "warn"}`}>{p.status}</span>{" "}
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
              <button onClick={() => void copy(p.body, say)}>Copy text</button>
              {p.status === "rejected" && <button onClick={() => void act(() => devopsApi.deletePost(workspaceId, p.id))}>Delete</button>}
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
        {c.author}, {ago(c.at * 1000)} · {c.relevant ? `suggested: ${c.reason}` : `not suggested: ${c.reason}`}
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
    const ok = await ask("Publish this post to your LinkedIn profile now? It becomes public and cannot be undone from StartIt.", { confirmLabel: "Publish to LinkedIn" });
    if (ok !== null && (await act(() => devopsApi.publishPost(workspaceId, post.id)))) say("Published to LinkedIn");
  }

  async function postedByHand() {
    const url = await ask("Paste the link to the post you published yourself.", { input: true, confirmLabel: "Mark as posted" });
    if (url) await act(() => devopsApi.markPosted(workspaceId, post.id, url));
  }

  return (
    <section className="dv-post">
      <div className="hint">
        <span className={`dv-badge ${post.status === "failed" ? "warn" : ""}`}>{post.status}</span> from {post.commits.length} commit
        {post.commits.length === 1 ? "" : "s"} · {post.model ? `drafted by ${post.model}` : "written by you"} · {ago(post.created_at)}
        {post.scheduled_at && <> · scheduled for {when(post.scheduled_at)}</>}
      </div>
      {post.error && <p className="warn">{post.error}</p>}
      <textarea aria-label="Post text" rows={8} value={body} disabled={!editable} onChange={(e) => setBody(e.target.value)} />
      <div className={body.length > LIMIT ? "warn" : "hint"}>
        {body.length} / {LIMIT} characters
      </div>
      <div className="dv-actions">
        {dirty && (
          <button
            onClick={() => void act(() => devopsApi.editPost(workspaceId, post.id, body))}
            title={post.status === "approved" ? "Editing withdraws the approval" : ""}
          >
            Save edit{post.status === "approved" ? " (withdraws approval)" : ""}
          </button>
        )}
        {(post.status === "draft" || post.status === "failed") && (
          <button className="primary" disabled={dirty || body.length > LIMIT} onClick={() => void act(() => devopsApi.approvePost(workspaceId, post.id))}>
            {post.status === "failed" ? "Approve again" : "Approve"}
          </button>
        )}
        {post.status === "approved" && !dirty && (
          <>
            <button className="primary" disabled={!connected} title={connected ? "" : "Connect LinkedIn above"} onClick={() => void publish()}>
              Publish now
            </button>
            <input
              type="datetime-local"
              aria-label="Publish at"
              value={when_}
              onChange={(e) => setWhen(e.target.value)}
              style={{ width: "auto" }}
            />
            <button
              disabled={!connected || fromLocalInput(when_) === null}
              onClick={() => void act(() => devopsApi.schedulePost(workspaceId, post.id, fromLocalInput(when_)))}
            >
              Schedule
            </button>
            {post.scheduled_at && <button onClick={() => void act(() => devopsApi.schedulePost(workspaceId, post.id, null))}>Clear schedule</button>}
          </>
        )}
        {(post.status === "approved" || post.status === "failed") && <button onClick={() => void postedByHand()}>Mark as posted manually</button>}
        <button onClick={() => void copy(body, say)}>Copy text</button>
        {post.status !== "publishing" && post.status !== "approved" && (
          <button onClick={() => void act(() => devopsApi.deletePost(workspaceId, post.id))}>Delete</button>
        )}
        {post.status !== "publishing" && post.status !== "failed" && (
          <button onClick={() => void act(() => devopsApi.rejectPost(workspaceId, post.id))}>Reject</button>
        )}
      </div>
    </section>
  );
}
