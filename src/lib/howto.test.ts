import { describe, expect, it } from "vitest";
import { SHOW_FIRST, isHowToOpen, parseHowTo } from "./howto";

describe("how-to box", () => {
  it("is open for the first visits, then closed", () => {
    for (let v = 0; v < SHOW_FIRST; v++) expect(isHowToOpen({ visits: v })).toBe(true);
    expect(isHowToOpen({ visits: SHOW_FIRST })).toBe(false);
  });
  it("remembers a choice over the visit count", () => {
    expect(isHowToOpen({ visits: 99, pref: "open" })).toBe(true);
    expect(isHowToOpen({ visits: 0, pref: "closed" })).toBe(false);
  });
  it("survives missing or damaged storage", () => {
    expect(parseHowTo(null)).toEqual({ visits: 0 });
    expect(parseHowTo("{nope")).toEqual({ visits: 0 });
    expect(parseHowTo('{"visits":2,"pref":"x"}')).toEqual({ visits: 2, pref: undefined });
  });
});
