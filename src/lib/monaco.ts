// Bundle Monaco locally: the default loader pulls it from a CDN, which the CSP blocks.
import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";

self.MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    if (label === "json") return new JsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new CssWorker();
    if (label === "html" || label === "handlebars" || label === "razor") return new HtmlWorker();
    if (label === "typescript" || label === "javascript") return new TsWorker();
    return new EditorWorker();
  },
};
loader.config({ monaco });

// Keep the editor on the same surface and accent as the rest of the app (see styles.css).
for (const [name, base, bg, accent, selection, line] of [
  ["startit-light", "vs", "#fbfcfb", "#0b7285", "#bde8f0", "#eef4f4"],
  ["startit-dark", "vs-dark", "#101010", "#2cc6e0", "#1c4a54", "#161a1b"],
] as const) {
  monaco.editor.defineTheme(name, {
    base,
    inherit: true,
    rules: [],
    colors: {
      "editor.background": bg,
      "editor.selectionBackground": selection,
      "editor.lineHighlightBackground": line,
      "editorCursor.foreground": accent,
      focusBorder: accent,
    },
  });
}

export { monaco };
