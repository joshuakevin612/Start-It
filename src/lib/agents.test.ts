import { describe, expect, it } from "vitest";
import { parseList, parseTaskIds } from "./agents";

describe("agent form parsing", () => {
  it("splits comma lists", () => {
    expect(parseList(" src/a.ts, src/b ,,")).toEqual(["src/a.ts", "src/b"]);
  });
  it("reads task numbers and rejects anything else", () => {
    expect(parseTaskIds("1, #3")).toEqual([1, 3]);
    expect(() => parseTaskIds("one")).toThrow();
  });
});
