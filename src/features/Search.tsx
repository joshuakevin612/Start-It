import { useState, type FormEvent } from "react";
import HowTo from "../components/HowTo";
import { NeedFolder } from "../components/EmptyState";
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

  const help = (
    <HowTo
      id="search"
      what="Finds a word or phrase inside every file of your project."
      steps={["Type what you are looking for in the box.", "Press Enter.", "Click a result to open that file at the right place."]}
    />
  );
  if (!workspace)
    return (
      <>
        <header className="panel-header">Search</header>
        <div className="panel-body">
          {help}
          <NeedFolder what="There is nothing to search yet." pad />
        </div>
      </>
    );

  return (
    <>
      <header className="panel-header">
        <span>Search</span>
        {help}
      </header>
      <form className="panel-form" onSubmit={(e) => void run(e)}>
        <input
          autoFocus
          value={query}
          disabled={!workspace}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Type a word, then press Enter"
        />
      </form>
      <div className="panel-body">
        {busy && <p className="hint pad">Searching…</p>}
        {!busy && hits && (
          <p className="hint pad">{hits.length === 500 ? "Showing the first 500 matches. Type more of the word to narrow it down." : `${hits.length} match${hits.length === 1 ? "" : "es"}`}</p>
        )}
        {!busy && hits && hits.length === 0 && <p className="hint pad">Nothing found. Try a shorter word or a different spelling.</p>}
        {hits?.map((h, i) => (
          <button key={i} className="hit" onClick={() => void openFile(h.path, h.line)}>
            <span className="hit-path">
              {h.path}, line {h.line}
            </span>
            <span className="hit-text">{h.text}</span>
          </button>
        ))}
      </div>
    </>
  );
}
