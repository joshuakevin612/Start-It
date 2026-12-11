import { useState, type FormEvent } from "react";
import { api, type Hit } from "../ipc";
import { useStore } from "../store";

export default function Search() {
  const { workspace, openFile, fail } = useStore();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(e: FormEvent) {
    e.preventDefault();
    if (!workspace || !query) return;
    setBusy(true);
    try {
      setHits(await api.search(workspace.id, query));
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="panel-header">Search</header>
      <form className="panel-form" onSubmit={(e) => void run(e)}>
        <input
          autoFocus
          value={query}
          disabled={!workspace}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={workspace ? "Find in files, then Enter" : "Open a folder first"}
        />
      </form>
      <div className="panel-body">
        {busy && <p className="hint pad">Searching…</p>}
        {!busy && hits && (
          <p className="hint pad">{hits.length === 500 ? "First 500 matches" : `${hits.length} matches`}</p>
        )}
        {hits?.map((h, i) => (
          <button key={i} className="hit" onClick={() => void openFile(h.path, h.line)}>
            <span className="hit-path">
              {h.path}:{h.line}
            </span>
            <span className="hit-text">{h.text}</span>
          </button>
        ))}
      </div>
    </>
  );
}
