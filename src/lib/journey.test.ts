import { describe, expect, it } from "vitest";
import { currentStep, journey, UNKNOWN, type JourneyFacts } from "./journey";

const none: JourneyFacts = { hasKey: false, hasIdea: false, hasBrief: false, tested: false, hasPage: false, published: false, people: 0, contacted: 0 };

describe("guided path", () => {
  it("starts at the first step", () => {
    const steps = journey(none);
    expect(steps.map((s) => s.id)).toEqual(["idea", "test", "page", "share", "talk"]);
    expect(currentStep(steps)?.id).toBe("idea");
  });
  it("points at the first unfinished step, even if a later one is done", () => {
    expect(currentStep(journey({ ...none, hasBrief: true, published: true }))?.id).toBe("test");
  });
  it("needs the page to be online, not only written", () => {
    expect(currentStep(journey({ ...none, hasBrief: true, tested: true, hasPage: true }))?.id).toBe("page");
  });
  it("claims nothing while still checking, and nothing is left when all is done", () => {
    expect(currentStep(journey(UNKNOWN))).toBeNull();
    const all = journey({ ...none, hasBrief: true, tested: true, published: true, people: 2, contacted: 1 });
    expect(all.every((s) => s.done)).toBe(true);
    expect(currentStep(all)).toBeNull();
  });
});
