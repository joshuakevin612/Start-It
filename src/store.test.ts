import { describe, expect, it } from "vitest";
import { renameTabs, type Tab } from "./store";

const file = (path: string): Tab => ({ kind: "file", key: `file:${path}`, path, content: "typed", saved: "old", hash: "h" });

describe("renameTabs", () => {
  it("moves a file's tab and keeps unsaved typing", () => {
    const { tabs, active } = renameTabs([file("a/one.ts"), file("a/one.ts.bak")], "file:a/one.ts", "a/one.ts", "a/two.ts");
    expect(tabs.map((t) => t.path)).toEqual(["a/two.ts", "a/one.ts.bak"]);
    expect(tabs[0]).toMatchObject({ key: "file:a/two.ts", content: "typed", saved: "old" });
    expect(active).toBe("file:a/two.ts");
  });
  it("moves everything inside a renamed folder and closes its comparisons", () => {
    const diff: Tab = { kind: "diff", key: "diff:false:a/x", path: "a/x", original: "", modified: "", title: "x" };
    const { tabs, active } = renameTabs([file("a/x"), diff, file("ab/y")], diff.key, "a", "b");
    expect(tabs.map((t) => t.path)).toEqual(["b/x", "ab/y"]);
    expect(active).toBe("file:ab/y");
  });
});
