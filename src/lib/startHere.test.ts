import { describe, expect, it } from "vitest";
import { buildChecklist, nextStep, progress, type StartFacts } from "./startHere";

const none: StartFacts = {
  hasKey: false, hasFolder: false, hasVenture: false, hasBrief: false,
  hasWarRoom: false, hasLanding: false, vercel: false, blob: false, published: false,
};

describe("Start here checklist", () => {
  it("has nothing done on a fresh install", () => {
    const items = buildChecklist(none);
    expect(items.map((i) => i.id)).toEqual(["key", "folder", "venture", "spark", "warroom", "landing", "connect", "publish"]);
    expect(progress(items)).toEqual({ done: 0, total: 8 });
    expect(nextStep(items)?.id).toBe("key");
  });
  it("marks only what is really done", () => {
    const items = buildChecklist({ ...none, hasKey: true, hasFolder: true, hasVenture: true });
    expect(progress(items).done).toBe(3);
    expect(nextStep(items)?.id).toBe("spark");
  });
  it("needs only Vercel: the Blob storage is created when the page is published", () => {
    const none_ = buildChecklist(none).find((i) => i.id === "connect")!;
    expect(none_.done).toBe(false);
    const one = buildChecklist({ ...none, vercel: true }).find((i) => i.id === "connect")!;
    expect(one.done).toBe(true);
    expect(one.note).toBeUndefined();
  });
  it("does not claim progress while still checking", () => {
    const items = buildChecklist({ ...none, hasKey: null, vercel: null, blob: null });
    expect(items[0].done).toBeNull();
    expect(items.find((i) => i.id === "connect")!.done).toBeNull();
    expect(progress(items).done).toBe(0);
  });
  it("opens the folder picker for the folder step and pages for the rest", () => {
    const items = buildChecklist(none);
    expect(items.find((i) => i.id === "folder")!.action).toEqual({ kind: "folder" });
    expect(items.find((i) => i.id === "key")!.action).toEqual({ kind: "goto", view: "keys" });
  });
});
