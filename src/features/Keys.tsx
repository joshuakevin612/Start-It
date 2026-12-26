import PageBar from "./journey/PageBar";
import { useCodeMode } from "../nav";
import More from "../components/More";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, type Kind, type Provider, type ProviderView } from "../ipc";
import { devopsApi } from "../ipc/devops";
import { keysApi, type BackupService, type KeysStatus, type ServiceKey } from "../ipc/keys";
import { launchpadApi, type Venture } from "../ipc/launchpad";
import HowTo from "../components/HowTo";
import Term from "../components/Term";
import { useStore } from "../store";

const DAY = 24 * 60 * 60 * 1000;
const when = (ms: number) => new Date(ms).toLocaleString();

/** What each kind of AI provider needs, written for someone who has never used an API key. */
const KINDS: Record<
  Kind,
  { name: string; model: string; url: string; keyPage: string; keyPageLabel: string; steps: string[]; modelHint: string }
> = {
  anthropic: {
    name: "Anthropic (Claude)",
    model: "claude-sonnet-5-5",
    url: "https://api.anthropic.com",
    keyPage: "https://platform.claude.com/settings/keys",
    keyPageLabel: "Get a key from Anthropic",
    steps: [
      "Click “Get a key from Anthropic”. A website opens in your browser. Sign in, or create a free account.",
      "If the site asks you to add credit (a few dollars is enough), do that first. You pay Anthropic directly for what you use.",
      "Click “API Keys” in the menu, then “Create Key”.",
      "Name it StartIt, then confirm.",
      "Copy the key. It starts with sk-ant-. The site shows it only once, so copy it right away.",
      "Come back here, paste it in the box below, and click Save.",
    ],
    modelHint: "claude-sonnet-5-5 is a good all-round choice. You can keep it.",
  },
  openai: {
    name: "OpenAI (ChatGPT)",
    model: "gpt-6.2-sol",
    url: "https://api.openai.com/v1",
    keyPage: "https://platform.openai.com/api-keys",
    keyPageLabel: "Get a key from OpenAI",
    steps: [
      "Click “Get a key from OpenAI”. A website opens in your browser. Sign in, or create an account.",
      "If the site asks you to add credit (a few dollars is enough), do that first. You pay OpenAI directly for what you use.",
      "Click “Create new secret key”.",
      "Name it StartIt. Leave the permissions on “All”.",
      "Copy the key. It starts with sk-. The site shows it only once, so copy it right away.",
      "Come back here, paste it in the box below, and click Save.",
    ],
    modelHint: "gpt-6.2-sol is meant for everyday work. You can keep it.",
  },
  gemini: {
    name: "Google Gemini",
    model: "gemini-3.8-flash",
    url: "https://generativelanguage.googleapis.com/v1beta",
    keyPage: "https://aistudio.google.com/apikey",
    keyPageLabel: "Get a key from Google",
    steps: [
      "Click “Get a key from Google”. A website opens in your browser. Sign in with your Google account.",
      "Click “Create API key”.",
      "If it asks for a project, pick the one it suggests, or create a new one.",
      "Copy the key. It starts with AIza.",
      "Come back here, paste it in the box below, and click Save.",
    ],
    modelHint: "gemini-3.8-flash is fast and cheap. You can keep it.",
  },
  openai_compatible: {
    name: "On this computer (Ollama)",
    model: "llama3.2",
    url: "http://localhost:11434/v1",
    keyPage: "https://ollama.com/download",
    keyPageLabel: "Get Ollama (free)",
    steps: [
      "This one runs on your own computer, so it needs no key and costs nothing.",
      "Click “Get Ollama (free)”, then download and install Ollama. Leave it running.",
      "Open the Terminal panel in StartIt (button at the bottom) and type: ollama pull llama3.2. Press Enter and wait for it to finish.",
      "Click Save below. You do not need to paste a key.",
    ],
    modelHint: "llama3.2 is a small model that runs on most computers. Use the name of any model you have downloaded.",
  },
};

const open = (url: string, fail: (e: unknown) => void) => void keysApi.openHelp(url).catch(fail);

function Status({ connected, checkedAt, noKey }: { connected: boolean; checkedAt: number | null; noKey?: boolean }) {
  if (!connected) return <span className="keys-status warn">Not added yet</span>;
  if (noKey) return <span className="keys-status ok">Ready ✓</span>;
  return (
    <span className="keys-status ok" title={checkedAt ? `Checked ${when(checkedAt)}` : ""}>Connected ✓</span>
  );
}

function Card({ title, purpose, status, startOpen, children }: { title: string; purpose: string; status: ReactNode; startOpen?: boolean; children: ReactNode }) {
  return (
    <details className="more keys-card" aria-label={title} open={startOpen || undefined}>
      <summary>
        <h3>{title}</h3>
        {status}
      </summary>
      <p>{purpose}</p>
      {children}
    </details>
  );
}

function Steps({ steps, children }: { steps: string[]; children?: ReactNode }) {
  return (
    <details className="keys-steps">
      <summary>How to get this key, step by step</summary>
      <ol>
        {steps.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ol>
      {children}
    </details>
  );
}

/** The optional second key. It is only used when the main key is refused. */
function Backup({
  service,
  id,
  has,
  explain,
  onChange,
  label,
}: {
  service: BackupService;
  id: string;
  has: boolean;
  explain: string;
  onChange: () => void;
  label: string;
}) {
  const { fail, say, ask } = useStore();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      say(await keysApi.backupSave(service, id, token));
      setToken("");
      onChange();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if ((await ask(`Remove the backup key for ${label}?`, { confirmLabel: "Remove" })) === null) return;
    await keysApi.backupRemove(service, id).then(onChange, fail);
  }
  return (
    <details className="keys-backup">
      <summary>Add a backup key (optional){has ? ", saved ✓" : ""}</summary>
      <p className="hint">{explain}</p>
      <form className="keys-row" onSubmit={(e) => void save(e)}>
        <input
          type="password"
          autoComplete="off"
          aria-label={`Backup key for ${label}`}
          placeholder={has ? "A backup key is saved. Paste a new one to replace it." : "Paste the backup key"}
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        <button disabled={!token.trim() || busy}>{busy ? "Checking…" : "Save backup"}</button>
        {has && (
          <button type="button" onClick={() => void remove()}>
            Remove backup
          </button>
        )}
      </form>
    </details>
  );
}

// ---------- AI model providers ----------

const blank = (kind: Kind, priority: number): Provider => ({
  id: "",
  kind,
  label: KINDS[kind].name,
  base_url: "",
  model: KINDS[kind].model,
  priority,
  enabled: true,
  input_price: null,
  output_price: null,
});
const price = (v: string) => (v === "" ? null : Number(v));

function ProviderCard({
  initial,
  view,
  onDone,
  onCancel,
}: {
  initial: Provider;
  view?: ProviderView;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const { fail, say, ask } = useStore();
  const [form, setForm] = useState<Provider>(initial);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const info = KINDS[form.kind];
  const local = form.kind === "openai_compatible";
  const set = (change: Partial<Provider>) => setForm((f) => ({ ...f, ...change }));
  const [models, setModels] = useState<string[] | null>(null);
  const [modelsNote, setModelsNote] = useState("");
  const canList = !!view && (view.has_key || local);

  // Once a key is saved, offer the account's real model list instead of a name to type.
  useEffect(() => {
    if (!canList || !view) return;
    let live = true;
    keysApi.providerModels(view.id).then(
      (list) => {
        if (!live) return;
        setModels(list);
        setModelsNote(list.length ? "" : "Your account did not list any. Type the name instead.");
      },
      () => live && setModelsNote(`The list could not be loaded, so type the name.`),
    );
    return () => {
      live = false;
    };
  }, [canList, view]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      say(await api.saveProvider(form, key || null));
      setKey("");
      onDone();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    const ok = await ask(`Remove ${form.label} and delete its saved keys?`, { confirmLabel: "Remove" });
    if (ok === null) return;
    await api.deleteProvider(form.id).then(onDone, fail);
  }

  return (
    <Card
      startOpen={!view}
      title={form.label || info.name}
      purpose="Lets StartIt’s AI features write and think for you."
      status={view ? <Status connected={view.has_key || local} checkedAt={view.checked_at} noKey={local && !view.has_key} /> : <span className="keys-status warn">Not saved yet</span>}
    >
      <Steps steps={info.steps}>
        <p className="hint">{info.modelHint}</p>
      </Steps>
      <div className="keys-row">
        <button type="button" onClick={() => open(info.keyPage, fail)}>
          {info.keyPageLabel}
        </button>
      </div>
      <form className="keys-form" onSubmit={(e) => void save(e)}>
        {!local && (
          <label>
            Key
            <input
              type="password"
              autoComplete="off"
              aria-label={`${form.label} key`}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={view?.has_key ? "A key is saved. Paste a new one to replace it." : "Paste your key here"}
            />
          </label>
        )}
        <label>
          Name
          <input required value={form.label} onChange={(e) => set({ label: e.target.value })} />
        </label>
        <label>
          Which AI
          {models && models.length > 0 ? (
            <select value={form.model} onChange={(e) => set({ model: e.target.value })}>
              {!models.includes(form.model) && (
                <option value={form.model}>{form.model} (not offered to your account, pick another)</option>
              )}
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          ) : (
            <input required value={form.model} onChange={(e) => set({ model: e.target.value })} />
          )}
          <small className="hint">
            {models && models.length > 0
              ? "These are the AIs your account can use. If one is busy or slow, pick another and press Save."
              : `The exact name of the AI to use. ${info.modelHint}`}{" "}
            {modelsNote}
          </small>
        </label>
        <details className="keys-advanced">
          <summary>Advanced</summary>
          <label>
            Web address of the service (leave empty to use the usual one)
            <input value={form.base_url} onChange={(e) => set({ base_url: e.target.value })} placeholder={info.url} />
          </label>
          <label>
            Order (1 is used first; if it fails, StartIt tries the next number)
            <input type="number" min={1} value={form.priority} onChange={(e) => set({ priority: Number(e.target.value) })} />
          </label>
          <label>
            Price for reading, in US dollars per million word pieces (“input tokens”). Optional, used to estimate your cost
            <input type="number" min={0} step="any" value={form.input_price ?? ""} onChange={(e) => set({ input_price: price(e.target.value) })} />
          </label>
          <label>
            Price for writing, in US dollars per million word pieces (“output tokens”). Optional
            <input type="number" min={0} step="any" value={form.output_price ?? ""} onChange={(e) => set({ output_price: price(e.target.value) })} />
          </label>
          {form.id && <p className="hint">Changing the address removes the saved key for safety. Paste it again when you save.</p>}
        </details>
        <label className="check">
          <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          Use this one
        </label>
        <div className="keys-row">
          <button className="primary" type="submit" disabled={busy || (!local && !form.id && !key.trim())}>
            {busy ? "Checking…" : "Save"}
          </button>
          {form.id && (
            <button type="button" onClick={() => void remove()}>
              Remove
            </button>
          )}
          {onCancel && (
            <button type="button" onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
      </form>
      {view && !local && view.has_key && (
        <Backup
          service="provider"
          id={view.id}
          has={view.has_backup}
          label={form.label}
          onChange={onDone}
          explain="A second key for the same account. If the main key is refused (wrong, expired or out of credit), StartIt tries this one once before moving on to your next AI provider."
        />
      )}
    </Card>
  );
}

function Models() {
  const { fail } = useStore();
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [adding, setAdding] = useState<Kind | null>(null);
  const load = useCallback(() => {
    setAdding(null);
    api.providers().then(setProviders, fail);
  }, [fail]);
  useEffect(load, [load]);
  return (
    <>
      <h2>AI</h2>
      {providers.length === 0 && !adding && (
        <p className="hint">Pick one company to start. The card shows you where to get the key.</p>
      )}
      {providers.map((p) => (
        <ProviderCard key={`${p.id}-${p.has_key}-${p.has_backup}-${p.checked_at}`} initial={p} view={p} onDone={load} />
      ))}
      {adding ? (
        <ProviderCard key={adding} initial={blank(adding, providers.length + 1)} onDone={load} onCancel={() => setAdding(null)} />
      ) : (
        <div className="keys-row" role="group" aria-label="Add an AI account">
          <span>{providers.length ? "Add another" : "Add an AI account"}</span>
          {(Object.keys(KINDS) as Kind[]).map((k) => (
            <button key={k} onClick={() => setAdding(k)}>
              {KINDS[k].name}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

// ---------- Vercel ----------

const VERCEL_STEPS = [
  "Click “Get a Vercel token”. Vercel opens in your browser. Sign in, or create a free account.",
  "Click “Create Token”.",
  "Name it StartIt. For “Scope”, pick your own account (or your team, if your projects belong to one).",
  "Pick how long it lasts. One year is fine.",
  "Click “Create”, then copy the token. Vercel shows it only once.",
  "If your projects belong to a team: open your team’s Settings, find “Team ID” (it starts with team_), and copy it into the Team ID box below. If you are not sure, leave it empty.",
  "Paste the token below and click Save.",
];

function VercelCard({ status, reload }: { status: ServiceKey; reload: () => void }) {
  const { fail, say, ask } = useStore();
  const [token, setToken] = useState("");
  const [team, setTeam] = useState(status.team ?? "");
  const [busy, setBusy] = useState(false);
  useEffect(() => setTeam(status.team ?? ""), [status.team]);

  async function connect(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const a = await devopsApi.vercelConnect(token, team);
      setToken("");
      say(`Saved. Vercel accepted the token (signed in as ${a.username}).`);
      reload();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if ((await ask("Remove your Vercel token and its backup? You will not be able to publish until you add one again.", { confirmLabel: "Remove" })) === null) return;
    await devopsApi.vercelDisconnect().then(reload, fail);
  }
  return (
    <Card
      title="Vercel"
      purpose="Puts your website on the internet."
      status={<Status connected={status.connected} checkedAt={status.checked_at} />}
    >
      <Steps steps={VERCEL_STEPS} />
      <div className="keys-row">
        <button type="button" onClick={() => open("https://vercel.com/account/settings/tokens", fail)}>
          Get a Vercel token
        </button>
      </div>
      <form className="keys-form" onSubmit={(e) => void connect(e)}>
        <label>
          Token
          <input
            type="password"
            autoComplete="off"
            aria-label="Vercel token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={status.connected ? "A token is saved. Paste a new one to replace it." : "Paste your token here"}
          />
        </label>
        <label>
          Team ID (optional, leave empty for a personal account)
          <input aria-label="Vercel team ID" value={team} onChange={(e) => setTeam(e.target.value)} placeholder="team_…" />
        </label>
        <div className="keys-row">
          <button className="primary" disabled={!token.trim() || busy}>
            {busy ? "Checking…" : "Save"}
          </button>
          {status.connected && (
            <>
              <button
                type="button"
                disabled={team.trim() === (status.team ?? "")}
                onClick={() => void devopsApi.vercelSetTeam(team).then(() => (say("Team saved"), reload()), fail)}
              >
                Save team only
              </button>
              <button type="button" onClick={() => void remove()}>
                Remove
              </button>
            </>
          )}
        </div>
      </form>
      {status.connected && (
        <Backup
          service="vercel"
          id=""
          has={status.has_backup}
          label="Vercel"
          onChange={reload}
          explain="A second token for the same Vercel account. If Vercel refuses the main token, StartIt tries this one once. Nothing is ever published twice."
        />
      )}
    </Card>
  );
}

// ---------- Vercel Blob (lead capture) ----------

const BLOB_STEPS = [
  "Click “Open Vercel Storage”. Sign in to Vercel if it asks. Open your website’s project, then its “Storage” tab.",
  "Click “Create Storage”, choose “Blob”, and click “Continue”.",
  "Give it a name, like your idea’s name followed by -leads.",
  "Set the access to Private, so only you can see the emails your visitors leave. Vercel cannot change this later.",
  "Tick “Add a read-write token env var to this connection”, then click Create. Without that tick, Vercel does not create the token this app needs.",
  "Back in the project, open Settings, then Environment Variables. Find the row named BLOB_READ_WRITE_TOKEN and show its value (Vercel hides it behind dots; the eye or Show control next to the row reveals it). Copy it. It starts with vercel_blob_rw_. If Vercel will not show the value, it was saved as a secret: delete the store and make it again with the box ticked.",
  "Pick your idea in the list below, paste the token, and click Save.",
];

function BlobCard() {
  const { fail, say, ask } = useStore();
  const [ventures, setVentures] = useState<Venture[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [id, setId] = useState("");
  const [status, setStatus] = useState<ServiceKey | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState("");

  useEffect(() => {
    launchpadApi.ventures().then((v) => {
      setVentures(v);
      const known = (x: string | null) => (x && v.some((w) => w.id === x) ? x : "");
      setId((cur) => known(cur) || known(localStorage.getItem("startit.launchpad.venture")) || v[0]?.id || "");
      setLoaded(true);
    }, fail);
  }, [fail]);

  async function createVenture(e: FormEvent) {
    e.preventDefault();
    try {
      const v = await launchpadApi.createVenture(newName.trim(), null);
      localStorage.setItem("startit.launchpad.venture", v.id);
      setVentures((list) => [...list, v]);
      setId(v.id);
      setNewName("");
      say(`“${v.name}” created. Its sign-up storage is set up when you publish its website.`);
    } catch (err) {
      fail(err);
    }
  }
  const reload = useCallback(() => {
    if (id) keysApi.blobStatus(id).then(setStatus, fail);
  }, [id, fail]);
  useEffect(reload, [reload]);
  const current = ventures.find((v) => v.id === id);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      say(await keysApi.blobSave(id, token));
      setToken("");
      reload();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if ((await ask("Remove this storage key and its backup? StartIt cannot bring in sign-ups until you add it again.", { confirmLabel: "Remove" })) === null) return;
    await keysApi.blobDelete(id).then(reload, fail);
  }

  return (
    <Card
      title="Sign-up storage"
      purpose="Keeps the emails visitors leave on your website until StartIt brings them into People."
      status={
        status?.connected ? (
          <span className="keys-status ok">Set up ✓</span>
        ) : (
          <span className="keys-status warn">Not set up yet</span>
        )
      }
    >
      {loaded && ventures.length === 0 ? (
        <form className="keys-form" onSubmit={(e) => void createVenture(e)}>
          <p className="hint">
            Each business idea keeps its own sign-ups, so first give your idea a name. You can change it
            later in the menu at the top left.
          </p>
          <label>
            Name of your business idea
            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="For example: Dog walking app" />
          </label>
          <div className="keys-row">
            <button className="primary" type="submit" disabled={!newName.trim()}>
              Create it
            </button>
          </div>
        </form>
      ) : (
        <>
          <label>
            Idea
            <select aria-label="Idea for sign-up storage" value={id} onChange={(e) => setId(e.target.value)}>
              {ventures.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
          <p>
            Nothing to do here. StartIt makes this private place in your Vercel account the first time you publish your website.
          </p>
          <p>
            {status?.auto_store ? (
              <span className="keys-status ok">Set up ✓</span>
            ) : status?.connected ? (
              <span className="keys-status ok">Set up ✓ with the storage you added</span>
            ) : (
              <span className="keys-status warn">Not set up yet</span>
            )}
          </p>
          <details className="keys-advanced">
            <summary>Use storage I made myself (advanced){status?.connected && !status.auto_store ? ", saved ✓" : ""}</summary>
            <p className="hint">
              Only for people who already made a private Blob store on Vercel. StartIt then uses it instead of
              creating its own storage space.
            </p>
            <Steps steps={BLOB_STEPS} />
            <div className="keys-row">
              <button type="button" onClick={() => open("https://vercel.com/dashboard/stores", fail)}>
                Open Vercel Storage
              </button>
            </div>
            <form className="keys-form" onSubmit={(e) => void save(e)}>
              <label>
                Token
                <input
                  type="password"
                  autoComplete="off"
                  aria-label="Blob token"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder={status?.connected && !status.auto_store ? "A token is saved. Paste a new one to replace it." : "vercel_blob_rw_…"}
                />
              </label>
              <div className="keys-row">
                <button className="primary" disabled={!token.trim() || !id || busy}>
                  {busy ? "Checking…" : "Save"}
                </button>
                {status?.connected && !status.auto_store && (
                  <button type="button" onClick={() => void remove()}>
                    Remove
                  </button>
                )}
              </div>
            </form>
            {status?.connected && current && (
              <Backup
                service="blob"
                id={id}
                has={status.has_backup}
                label={`sign-ups for ${current.name}`}
                onChange={reload}
                explain="This key belongs to a second storage space. StartIt also brings in the sign-ups kept there."
              />
            )}
          </details>
        </>
      )}
    </Card>
  );
}

// ---------- LinkedIn ----------

const LINKEDIN_STEPS = [
  "Click “Open LinkedIn Developers”. Sign in with the LinkedIn account that will post.",
  "Click “Create app”. Give it a name (for example StartIt). LinkedIn needs a Company Page for the app. If you do not have one, you can create a free page, then choose it here. Add any logo, accept the terms, and create the app.",
  "Open the “Products” tab of your app. Click “Request access” for “Share on LinkedIn” and for “Sign In with LinkedIn using OpenID Connect”. Both are usually approved straight away.",
  "Click “Open the token generator”. Choose your app.",
  "Tick these three permissions: openid, profile and w_member_social.",
  "Click “Request access token”, sign in if asked, and allow. Copy the token it shows.",
  "Paste it in the box below and click Save.",
  "LinkedIn tokens stop working after about 60 days. When posting says the token expired, repeat steps 4 to 7.",
];

function LinkedInCard({ status, reload }: { status: ServiceKey; reload: () => void }) {
  const { fail, say, ask } = useStore();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  async function connect(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const name = await devopsApi.linkedinConnect(token);
      setToken("");
      say(`Saved. LinkedIn accepted the token (signed in as ${name}).`);
      reload();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if ((await ask("Remove your LinkedIn token and its backup? You can still copy posts and post them by hand.", { confirmLabel: "Remove" })) === null) return;
    await devopsApi.linkedinDisconnect().then(reload, fail);
  }
  const expires = status.checked_at ? new Date(status.checked_at + 60 * DAY).toLocaleDateString() : null;
  return (
    <Card
      title="LinkedIn"
      purpose="Puts your posts on LinkedIn when you press Post."
      status={<Status connected={status.connected} checkedAt={status.checked_at} />}
    >
      <Steps steps={LINKEDIN_STEPS} />
      <div className="keys-row">
        <button type="button" onClick={() => open("https://www.linkedin.com/developers/apps", fail)}>
          Open LinkedIn Developers
        </button>
        <button type="button" onClick={() => open("https://www.linkedin.com/developers/tools/oauth/token-generator", fail)}>
          Open the token generator
        </button>
        <button type="button" onClick={() => open("https://learn.microsoft.com/en-us/linkedin/shared/authentication/authentication", fail)}>
          How LinkedIn tokens work
        </button>
      </div>
      {status.connected && expires && (
        <p className="hint">This key will probably stop working around {expires}. LinkedIn ends them after about 60 days.</p>
      )}
      <form className="keys-form" onSubmit={(e) => void connect(e)}>
        <label>
          Token
          <input
            type="password"
            autoComplete="off"
            aria-label="LinkedIn token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={status.connected ? "A token is saved. Paste a new one to replace it." : "Paste your token here"}
          />
        </label>
        <div className="keys-row">
          <button className="primary" disabled={!token.trim() || busy}>
            {busy ? "Checking…" : "Save"}
          </button>
          {status.connected && (
            <button type="button" onClick={() => void remove()}>
              Remove
            </button>
          )}
        </div>
      </form>
      {status.connected && (
        <Backup
          service="linkedin"
          id=""
          has={status.has_backup}
          label="LinkedIn"
          onChange={reload}
          explain="A second token, ideally made at a different time so it expires later. If LinkedIn refuses the main token, StartIt tries this one once. A refused post was never published, so nothing is posted twice."
        />
      )}
    </Card>
  );
}

// ---------- Gmail ----------

const GMAIL_STEPS = [
  "Click “Open Google app passwords” and sign in with the Gmail account you want to send from.",
  "If Google says the setting is not available, turn on 2-Step Verification for your account first, then come back.",
  "Type a name, for example StartIt, and click Create.",
  "Google shows 16 letters. Copy them, paste them in the box below and click Save.",
];

function GmailCard() {
  const { fail, say, ask } = useStore();
  const [saved, setSaved] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const reload = useCallback(() => void keysApi.gmailAddress().then(setSaved, fail), [fail]);
  useEffect(reload, [reload]);
  async function connect(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await keysApi.gmailSave(address, password);
      setPassword("");
      say("Saved. Google accepted it.");
      reload();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if ((await ask("Stop sending from this Gmail account? You can still copy emails and send them yourself.", { confirmLabel: "Remove" })) === null) return;
    await keysApi.gmailRemove().then(reload, fail);
  }
  return (
    <Card
      title="Gmail"
      purpose="Lets you send an email to someone in your list without leaving StartIt. Nothing is sent until you press Send and confirm."
      status={saved ? <span className="keys-status ok">Connected ✓ {saved}</span> : <span className="keys-status warn">Not added yet</span>}
    >
      <Steps steps={GMAIL_STEPS} />
      <div className="keys-row">
        <button type="button" onClick={() => open("https://myaccount.google.com/apppasswords", fail)}>
          Open Google app passwords
        </button>
      </div>
      <form className="keys-form" onSubmit={(e) => void connect(e)}>
        <label>
          Your Gmail address
          <input type="email" aria-label="Your Gmail address" value={address} onChange={(e) => setAddress(e.target.value)} />
        </label>
        <label>
          App password (not your normal password)
          <input type="password" autoComplete="off" aria-label="Gmail app password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <div className="keys-row">
          <button className="primary" disabled={!address.trim() || !password.trim() || busy}>
            {busy ? "Checking…" : "Save"}
          </button>
          {saved && (
            <button type="button" onClick={() => void remove()}>
              Remove
            </button>
          )}
        </div>
      </form>
    </Card>
  );
}

export default function Keys() {
  const codeMode = useCodeMode((c) => c.on);
  const { fail } = useStore();
  const [status, setStatus] = useState<KeysStatus | null>(null);
  const reload = useCallback(() => void keysApi.status().then(setStatus, fail), [fail]);
  useEffect(reload, [reload]);
  return (
    <div className="page">
      <PageBar title="Keys">
      <HowTo
        id="keys"
        what={
          <>
            Every account StartIt needs is added here, in one place. A <Term k="token">key</Term> is a long password that lets StartIt use another company's service for you, such as an AI company or Vercel.
          </>
        }
        steps={[
          "Start with “AI”. Pick one company (Anthropic or OpenAI are the usual choices) and click its name next to “Add an AI account”.",
          "Open “How to get this key, step by step” on the card, click the button that opens the company's website, and follow the steps there.",
          "Copy the key, come back, paste it in the box and click Save. StartIt checks that it works.",
          "Later, when you want to put a page on the internet, do the same for Vercel. Gmail is only for sending email from here.",
        ]}
      />
      </PageBar>
      <div className="panel keys">
      <Models />
      <h2>Publishing</h2>
      {status && <VercelCard status={status.vercel} reload={reload} />}
      <h2>Email</h2>
      <GmailCard />
      {codeMode && (
        <More label="Other accounts">
          <BlobCard />
          {status && <LinkedInCard status={status.linkedin} reload={reload} />}
        </More>
      )}
      <p className="hint">Keys are kept in this computer’s own password store. StartIt never shows a saved key again.</p>
      </div>
    </div>
  );
}
