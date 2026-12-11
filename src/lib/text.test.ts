import { describe, expect, it } from "vitest";
import { baseName, matchEol, segments } from "./text";

describe("segments", () => {
  it("separates code from prose", () => {
    const parts = segments("Here:\n```ts\nconst a = 1;\n```\ndone");
    expect(parts.map((p) => p.code)).toEqual([false, true, false]);
    expect(parts[1]).toMatchObject({ lang: "ts", text: "const a = 1;\n" });
  });

  it("keeps shorter fences inside a longer one", () => {
    const parts = segments("````md\n```\nx\n```\n````\n");
    expect(parts[0]).toMatchObject({ code: true, text: "```\nx\n```\n" });
  });

  it("leaves an unfinished block as prose", () => {
    expect(segments("```js\nhalf").every((p) => !p.code)).toBe(true);
  });
});

describe("file helpers", () => {
  it("keeps CRLF files CRLF", () => {
    expect(matchEol("a\nb\n", "x\r\ny")).toBe("a\r\nb\r\n");
    expect(matchEol("a\r\nb", "x\ny")).toBe("a\nb");
  });

  it("takes the last path part", () => {
    expect(baseName("C:\\Users\\me\\project\\")).toBe("project");
    expect(baseName("src/a.ts")).toBe("a.ts");
  });
});
