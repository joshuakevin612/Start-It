import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type Kind, type ModelCall, type Provider, type ProviderView } from "../ipc";
import { useStore } from "../store";

const KINDS: Record<Kind, { name: string; url: string; model: string }> = {
  anthropic: { name: "Anthropic", url: "https://api.anthropic.com", model: "claude-sonnet-5-5" },
  openai: { name: "OpenAI", url: "https://api.openai.com/v1", model: "" },
  gemini: { name: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta", model: "" },
  openai_compatible: { name: "OpenAI-compatible / local", url: "http://localhost:11434/v1", model: "" },
};

const blank = (priority: number): Provider => ({
  id: "",
  kind: "anthropic",
  label: "Anthropic",
  base_url: "",
  model: KINDS.anthropic.model,
  priority,
  enabled: true,
  input_price: null,
  output_price: null,
});

const price = (v: string) => (v === "" ? null : Number(v));

export default function Settings() {
  const { fail, ask, say } = useStore();
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [calls, setCalls] = useState<ModelCall[]>([]);
  const [form, setForm] = useState<Provider | null>(null);
  const [key, setKey] = useState("");

  const load = useCallback(() => {
    api.providers().then(setProviders, fail);
    api.modelCalls().then(setCalls, fail);
  }, [fail]);
  useEffect(load, [load]);

  const edit = (p: Provider) => {
    setForm(p);
    setKey("");
  };
  const set = (change: Partial<Provider>) => setForm((f) => f && { ...f, ...change });

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    try {
      await api.saveProvider(form, key || null);
      setForm(null);
      setKey("");
      say("Provider saved");
      load();
    } catch (err) {
      fail(err);
    }
  }

  async function remove(p: ProviderView) {
    const ok = await ask(`Remove ${p.label} and delete its saved key?`, { confirmLabel: "Remove" });
    if (ok === null) return;
    await api.deleteProvider(p.id).then(load, fail);
  }

  return (
    <div className="page">
      <h2>Model providers</h2>
      <p className="hint">
        Your own API keys, stored in the Windows Credential Manager. Providers are tried in order; the next one is used if
        a request fails before any reply text arrives.
      </p>
      <table>
        <thead>
          <tr>
            <th>Order</th>
            <th>Name</th>
            <th>Model</th>
            <th>Key</th>
            <th>State</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {providers.map((p) => (
            <tr key={p.id}>
              <td>{p.priority}</td>
              <td>{p.label}</td>
              <td>
                <code>{p.model}</code>
              </td>
              <td>{p.has_key ? "saved" : "none"}</td>
              <td>{p.enabled ? "on" : "off"}</td>
              <td className="actions">
                <button onClick={() => edit(p)}>Edit</button>
                <button onClick={() => void remove(p)}>Remove</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!form && (
        <button className="primary" onClick={() => edit(blank(providers.length + 1))}>
          Add provider
        </button>
      )}

      {form && (
        <form className="provider-form" onSubmit={(e) => void save(e)}>
          <label>
            Type
            <select
              value={form.kind}
              onChange={(e) => {
                const kind = e.target.value as Kind;
                set({ kind, label: KINDS[kind].name, model: KINDS[kind].model, base_url: "" });
              }}
            >
              {Object.entries(KINDS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Name
            <input required value={form.label} onChange={(e) => set({ label: e.target.value })} />
          </label>
          <label>
            Model id
            <input
              required
              value={form.model}
              onChange={(e) => set({ model: e.target.value })}
              placeholder="exact id from the provider"
            />
          </label>
          <label>
            Base URL
            <input
              value={form.base_url}
              onChange={(e) => set({ base_url: e.target.value })}
              placeholder={KINDS[form.kind].url}
            />
          </label>
          <label>
            API key
            <input
              type="password"
              autoComplete="off"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={form.id ? "leave empty to keep the saved key" : "paste your key"}
            />
          </label>
          <label>
            Order (1 is first)
            <input
              type="number"
              min={1}
              value={form.priority}
              onChange={(e) => set({ priority: Number(e.target.value) })}
            />
          </label>
          <label>
            Input price, USD per million tokens (optional)
            <input
              type="number"
              min={0}
              step="any"
              value={form.input_price ?? ""}
              onChange={(e) => set({ input_price: price(e.target.value) })}
            />
          </label>
          <label>
            Output price, USD per million tokens (optional)
            <input
              type="number"
              min={0}
              step="any"
              value={form.output_price ?? ""}
              onChange={(e) => set({ output_price: price(e.target.value) })}
            />
          </label>
          <label className="check">
            <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            Enabled
          </label>
          {form.id && <p className="hint">Changing the type or base URL removes the saved key, so enter it again.</p>}
          <div className="actions">
            <button className="primary" type="submit">
              Save
            </button>
            <button type="button" onClick={() => setForm(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <h2>Recent model calls</h2>
      {calls.length === 0 ? (
        <p className="hint">No calls yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Model</th>
              <th>Latency</th>
              <th>Tokens in / out</th>
              <th>Cost (estimate)</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {calls.map((c, i) => (
              <tr key={i}>
                <td>{new Date(c.at).toLocaleString()}</td>
                <td>
                  <code>{c.model}</code>
                </td>
                <td>{(c.latency_ms / 1000).toFixed(1)} s</td>
                <td>
                  {c.input_tokens ?? "–"} / {c.output_tokens ?? "–"}
                </td>
                <td>{c.cost_estimate == null ? "–" : `$${c.cost_estimate.toFixed(4)}`}</td>
                <td className={c.error ? "warn" : ""}>{c.error ?? "ok"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
