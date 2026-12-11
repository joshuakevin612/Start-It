import Editor, { DiffEditor, type OnMount } from "@monaco-editor/react";
import { useEffect, useRef, useState } from "react";
import { monaco } from "../lib/monaco";
import { baseName } from "../lib/text";
import { isDirty, useStore } from "../store";
import logo from "../assets/logo.png";

export default function EditorArea({ theme }: { theme: "dark" | "light" }) {
  const { tabs, active, workspace, activate, close, edit, save, applyProposal, openFolder } = useStore();
  const tab = tabs.find((t) => t.key === active);
  const editor = useRef<Parameters<OnMount>[0] | null>(null);
  const [mounted, setMounted] = useState(0);
  const monacoTheme = `startit-${theme}`;
  const line = tab?.kind === "file" ? tab.line : undefined;

  useEffect(() => {
    if (line && editor.current) {
      editor.current.revealLineInCenter(line);
      editor.current.setPosition({ lineNumber: line, column: 1 });
      editor.current.focus();
    }
  }, [line, active, mounted]);

  const content = tab?.kind === "file" ? tab.content : undefined;
  useEffect(() => {
    const model = editor.current?.getModel();
    if (!model || content === undefined || tab?.kind !== "file") return;
    if (model.uri.toString() !== monaco.Uri.parse(`file:///${workspace?.id}/${tab.path}`).toString()) return;
    // An edit operation, not setValue, so undo still works.
    if (model.getValue() !== content)
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: content }], () => null);
  }, [content, active, mounted]);

  // Free models of closed file tabs, and of any diff that is not on screen. This runs after
  // the editor has let go of them; letting the wrapper dispose them first makes Monaco throw.
  useEffect(() => {
    const keep = new Set(
      tabs.filter((t) => t.kind === "file").map((t) => monaco.Uri.parse(`file:///${workspace?.id}/${t.path}`).toString()),
    );
    for (const model of monaco.editor.getModels()) {
      const { scheme } = model.uri;
      const stale = scheme === "file" ? !keep.has(model.uri.toString()) : scheme === "diff" && tab?.kind !== "diff";
      if (stale) model.dispose();
    }
  }, [tabs, workspace, tab]);

  return (
    <div className="editor-area">
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <div key={t.key} className={`tab${t.key === active ? " active" : ""}`}>
            <button role="tab" aria-selected={t.key === active} onClick={() => activate(t.key)} title={t.path}>
              {t.kind === "diff" ? "Δ " : ""}
              {baseName(t.path)}
              {isDirty(t) ? " ●" : ""}
            </button>
            <button className="tab-close" title="Close this file" aria-label={`Close ${t.path}`} onClick={() => void close(t.key)}>
              ×
            </button>
          </div>
        ))}
      </div>

      {!tab && (
        <div className="empty">
          <img src={logo} width={112} height={112} alt="" />
          <h2>START-IT</h2>
          {workspace ? (
            <p>
              Click a file in the Files list on the left to edit it. Nothing is open right now.
            </p>
          ) : (
            <>
              <p>Open the folder where your project lives to start. Not sure? Create an empty folder in Windows and open it.</p>
              <button className="primary" onClick={() => void openFolder()}>
                Open a project folder
              </button>
            </>
          )}
        </div>
      )}

      {tab?.kind === "file" && (
        <div className="editor-host">
          <Editor
            path={`file:///${workspace?.id}/${tab.path}`}
            value={tab.content}
            theme={monacoTheme}
            keepCurrentModel
            onChange={(value) => edit(tab.key, value ?? "")}
            onMount={(instance) => {
              editor.current = instance;
              setMounted((n) => n + 1);
              instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
                const current = useStore.getState().active;
                if (current) void save(current);
              });
              instance.onDidDispose(() => (editor.current = null));
            }}
            options={{ automaticLayout: true, fontSize: 13, scrollBeyondLastLine: false }}
          />
        </div>
      )}

      {tab?.kind === "diff" && (
        <>
          <div className="diff-bar">
            <span title="Left: the file now. Right: how it would look after the change.">
              {tab.title} — left is now, right is after the change
            </span>
            {tab.proposal && (
              <span className="actions">
                <button className="primary" onClick={() => void applyProposal(tab.key)}>
                  Apply this change to the file
                </button>
                <button onClick={() => void close(tab.key)}>Do not apply</button>
              </span>
            )}
          </div>
          <div className="editor-host">
            <DiffEditor
              key={tab.key}
              keepCurrentOriginalModel
              keepCurrentModifiedModel
              original={tab.original}
              modified={tab.modified}
              originalModelPath={`diff:///original/${tab.key}/${baseName(tab.path)}`}
              modifiedModelPath={`diff:///modified/${tab.key}/${baseName(tab.path)}`}
              theme={monacoTheme}
              options={{ readOnly: true, automaticLayout: true, fontSize: 13 }}
            />
          </div>
        </>
      )}
    </div>
  );
}
