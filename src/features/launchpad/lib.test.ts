import { describe, expect, it } from "vitest";
import { liftoff, readableOn, splitLines, splitUrls, staleMessage, timeAgo, verdict } from "./lib";

describe("staleMessage", () => {
  it("names what changed, in plain words", () => {
    const text = staleMessage({ kind: "war_room", built_on: 3, current: 5, changed: ["pricing", "target_customer"] }, "report");
    expect(text).toBe("You changed your idea (pricing, who it is for) since this report was made.");
  });
});

describe("splitting", () => {
  it("keeps non-empty trimmed lines", () => {
    expect(splitLines("a\r\n\n  b  \n")).toEqual(["a", "b"]);
  });
  it("splits addresses on whitespace and commas", () => {
    expect(splitUrls("a.com, b.com\nhttps://c.com  ")).toEqual(["a.com", "b.com", "https://c.com"]);
  });
});

describe("readableOn", () => {
  it("picks a readable text color", () => {
    expect(readableOn("#ffffff")).toBe("#000000");
    expect(readableOn("#101820")).toBe("#ffffff");
    expect(readableOn("#0b7285")).toBe("#ffffff");
    expect(readableOn("red")).toBeNull();
  });
});

describe("liftoff", () => {
  it("is the rounded mean", () => {
    expect(liftoff(40, 81, 60)).toBe(60);
    expect(liftoff(1, 2, 2)).toBe(2);
  });
});

describe("timeAgo", () => {
  it("reads naturally", () => {
    expect(timeAgo(1000, 1000 + 30_000)).toBe("just now");
    expect(timeAgo(0, 5 * 60_000)).toBe("5 min ago");
    expect(timeAgo(0, 3 * 3_600_000)).toBe("3 h ago");
  });
});

describe("verdict", () => {
  it("changes at 45 and 70", () => {
    expect([44, 45, 69, 70].map(verdict)).toEqual(["Think again", "Change this first", "Change this first", "Looks promising"]);
  });
});
