import { describe, expect, it } from "vitest";
import { isHowToOpen, parseHowTo } from "./howto";

describe("how-to box", () => {
  it("starts closed", () => {
    expect(isHowToOpen({ visits: 0 })).toBe(false);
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
