import { Copy } from "lucide-react";
import { useState } from "react";
import ErrorLine from "../../components/ErrorLine";
import Fold from "../../components/Fold";
import HowTo from "../../components/HowTo";
import More from "../../components/More";
import { goTo } from "../../nav";
import { devopsApi, type Candidate, type Post } from "../../ipc/devops";
import { useStore } from "../../store";
import PageBar from "../journey/PageBar";
import { copy, useAct, usePoll } from "./hooks";
import { ago, fromLocalInput, plainSubject, toLocalInput } from "./lib";

const LIMIT = 3000;
const MOST = 15;
const soon = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

/** Pick what you did, let the AI write a LinkedIn post about it, then post it yourself or from here. */
export default function Shiplog({ workspaceId }: { workspaceId: string }) {
  const { fail } = useStore();
  const { data, reload } = usePoll(() => devopsApi.shiplog(workspaceId), 5000);
  const act = useAct(reload);
  const [picked, setPicked] = useState<string[]>([]);
  const [request, setRequest] = useState<string | null>(null);

  const bar = (
    <PageBar title="Posts">
      <HowTo
        id="shiplog"
        what="Tell people on LinkedIn what you have been working on. The AI writes the post from the versions you saved. Nothing goes online until you say so."
        steps={["Tick what the post should be about.", "Press “Write a post” and change anything you like.", "Post it from here, or copy the text and post it yourself."]}
      />
    </PageBar>
  );
  if (!data) return bar;
  const toggle = (hash: string) => setPicked((p) => (p.includes(hash) ? p.filter((h) => h !== hash) : [...p, hash]));
  const waiting = data.posts.filter((p) => ["draft", "approved", "publishing", "failed"].includes(p.status));
  const past = data.posts.filter((p) => ["published", "rejected"].includes(p.status));
  const good = data.candidates.filter((c) => c.relevant);
  const small = data.candidates.filter((c) => !c.relevant);

  async function write() {
    const id = crypto.randomUUID();
    setRequest(id);
    try {
      await devopsApi.generatePost(workspaceId, picked, id);
      setPicked([]);
      await reload();
    } catch (e) {
      fail(e);
    } finally {
      setRequest(null);
    }
  }

  const row = (c: Candidate) => (
    <label key={c.hash} className="pick">
      <input type="checkbox" disabled={!!request} checked={picked.includes(c.hash)} onChange={() => toggle(c.hash)} />
      <span className="pick-what">{plainSubject(c.subject)}</span>
      <span className="quiet">
        {c.reason}, {ago(c.at * 1000)}
      </span>
    </label>
  );

  return (
    <>
      {bar}
      <div className="split posts">
        <section className="panel picks">
          {data.candidates.length === 0 ? (
            <div className="blank">
              <p>{data.is_repo ? "You have posted about everything" : "Save a version of your work first"}</p>
              <button className={data.is_repo ? "" : "primary"} onClick={() => goTo("git")}>
                Go to Saved versions
              </button>
            </div>
          ) : (
            <>
              <h2>What is it about?</h2>
              <div className="pick-list">
                {good.map(row)}
                {small.length > 0 && (good.length > 0 ? <More label="Small things most people would skip">{small.map(row)}</More> : small.map(row))}
              </div>
              <div className="pick-do">
                {picked.length > MOST && <p className="warn">Pick {MOST} at most.</p>}
                {request ? (
                  <>
                    <span className="lp-busy" role="status">
                      <i className="think" aria-hidden="true" />
                      Writing
                    </span>
                    <button onClick={() => void devopsApi.cancelRequest(request)}>Stop</button>
                  </>
                ) : (
                  <button className="primary" disabled={picked.length === 0 || picked.length > MOST} onClick={() => void write()}>
                    {picked.length > 1 ? `Write a post about these ${picked.length}` : "Write a post"}
                  </button>
                )}
              </div>
            </>
          )}
        </section>
        <div className="post-list">
          {request && (
            <section className="panel post-ghost" aria-hidden="true">
              <i /><i /><i /><i />
            </section>
          )}
          {waiting.map((p) => (
            <PostCard key={p.id} post={p} workspaceId={workspaceId} act={act} connected={data.linkedin_connected} />
          ))}
          {!request && waiting.length === 0 && (
            <section className="panel blank grow">
              <p>Your post appears here</p>
            </section>
          )}
          {past.length > 0 && (
            <section className="panel extras">
              <More label="Earlier posts">
                {past.map((p) => (
                  <Fold key={p.id} title={p.body.split("\n")[0].slice(0, 90)} tag={<span className="quiet">{p.status === "published" ? `Posted ${ago(p.published_at ?? p.created_at)}` : "Not used"}</span>}>
                    <p className="post-text">{p.body}</p>
                    <div className="actions">
                      <button onClick={() => void copy(p.body, useStore.getState().say)}>Copy text</button>
                      {p.external_url && <button onClick={() => void copy(p.external_url!, useStore.getState().say)}>Copy link</button>}
                      {p.status === "rejected" && (
                        <button className="plain danger" onClick={() => void act(() => devopsApi.deletePost(workspaceId, p.id))}>
                          Delete
                        </button>
                      )}
                    </div>
                  </Fold>
                ))}
              </More>
            </section>
          )}
        </div>
      </div>
    </>
  );
}

type Act = (action: () => Promise<unknown>) => Promise<boolean>;

function PostCard({ post, workspaceId, act, connected }: { post: Post; workspaceId: string; act: Act; connected: boolean }) {
  const { say, ask } = useStore();
  const [body, setBody] = useState(post.body);
  const [later, setLater] = useState(false);
  const [time, setTime] = useState(toLocalInput(Date.now() + 3_600_000));
  const [busy, setBusy] = useState(false);
  const planned = post.scheduled_at !== null && post.status === "approved";
  const sending = post.status === "publishing" || busy;
  const over = body.length > LIMIT;
  const at = fromLocalInput(time);

  /** The backend only sends text the owner approved: save what is on screen, then record the yes just given. */
  async function approve() {
    const changed = body !== post.body;
    if (changed) await devopsApi.editPost(workspaceId, post.id, body);
    if (changed || post.status !== "approved") await devopsApi.approvePost(workspaceId, post.id);
  }

  async function publish() {
    if ((await ask("Post this on your LinkedIn profile now? Anyone can see it. To take it back you have to delete it on LinkedIn.", { confirmLabel: "Post it" })) === null) return;
    setBusy(true);
    if (
      await act(async () => {
        await approve();
        await devopsApi.publishPost(workspaceId, post.id);
      })
    )
      say("Posted on LinkedIn");
    setBusy(false);
  }

  async function plan() {
    if (at === null) return;
    if ((await ask(`Post this on your LinkedIn profile on ${soon(at)}? It goes out by itself if StartIt is running then. You can cancel until that moment.`, { confirmLabel: "Post it then" })) === null) return;
    if (
      await act(async () => {
        await approve();
        await devopsApi.schedulePost(workspaceId, post.id, at);
      })
    )
      setLater(false);
  }

  async function postedByHand() {
    const url = await ask("Paste the web address of your post, so StartIt can keep it with this text.", { input: true, confirmLabel: "Save" });
    if (!url) return;
    await act(async () => {
      if (post.status !== "failed") await approve();
      await devopsApi.markPosted(workspaceId, post.id, url);
    });
  }

  return (
    <section className="panel post" data-planned={planned}>
      {planned && <p className="lp-banner">Goes out on {soon(post.scheduled_at!)}, if StartIt is running.</p>}
      {post.error && (
        <p className="warn">
          <ErrorLine error={post.error} />
        </p>
      )}
      <textarea aria-label="Post text" value={body} disabled={planned || sending} onChange={(e) => setBody(e.target.value)} onBlur={() => body !== post.body && body.trim() && void act(() => devopsApi.editPost(workspaceId, post.id, body))} />
      {body.length > LIMIT - 300 && <p className={over ? "warn" : "hint"}>{over ? `${body.length - LIMIT} characters too long for LinkedIn` : `${LIMIT - body.length} characters left`}</p>}
      <div className="actions">
        {sending ? (
          <span className="lp-busy" role="status">
            <i className="think" aria-hidden="true" />
            Posting
          </span>
        ) : planned ? (
          <button onClick={() => void act(() => devopsApi.schedulePost(workspaceId, post.id, null))}>Don’t post it</button>
        ) : (
          <>
            {connected && (
              <button className="primary" disabled={over || !body.trim()} onClick={() => void publish()}>
                Post on LinkedIn
              </button>
            )}
            {connected && (
              <button aria-expanded={later} onClick={() => setLater(!later)}>
                Post later
              </button>
            )}
            <button className={connected ? "" : "primary"} onClick={() => void copy(body, say)}>
              <Copy size={16} strokeWidth={1.6} aria-hidden="true" />
              Copy text
            </button>
            {!connected && <button onClick={() => goTo("keys")}>Connect LinkedIn</button>}
          </>
        )}
      </div>
      {later && !planned && !sending && (
        <div className="actions post-later">
          <input type="datetime-local" aria-label="Day and time" value={time} onChange={(e) => setTime(e.target.value)} />
          <button disabled={at === null || at < Date.now() || over || !body.trim()} onClick={() => void plan()}>
            Post it then
          </button>
        </div>
      )}
      {!planned && !sending && (
        <More label="More">
          <div className="actions">
            <button onClick={() => void postedByHand()}>I posted it myself</button>
            {post.status === "failed" ? (
              <button className="plain danger" onClick={() => void act(() => devopsApi.deletePost(workspaceId, post.id))}>
                Delete
              </button>
            ) : (
              <button className="plain danger" onClick={() => void act(() => devopsApi.rejectPost(workspaceId, post.id))}>
                Don’t use it
              </button>
            )}
          </div>
        </More>
      )}
    </section>
  );
}
