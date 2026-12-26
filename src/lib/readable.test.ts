import { describe, expect, it } from "vitest";
import { plainAction, plainActor, plainTarget } from "./readable";

describe("plain words for the record", () => {
  it("spells out actions and names the owner", () => {
    expect(plainAction("landing.design")).toBe("Changed the website’s design");
    expect(plainAction("something.new_here")).toBe("Something new here");
    expect(plainActor("user")).toBe("You");
    expect(plainActor("agent:worker")).toBe("Worker");
  });
  it("removes codes and keeps names", () => {
    expect(plainTarget("3f2b8c1a-1111-2222-3333-444455556666")).toBe("");
    expect(plainTarget("beb6eff Fix greeting")).toBe("Fix greeting");
    expect(plainTarget("#147")).toBe("");
    expect(plainTarget("12 approved")).toBe("approved");
    expect(plainTarget("E2E keys local")).toBe("E2E keys local");
    expect(plainTarget("src/defaced.ts")).toBe("src/defaced.ts");
  });
});
