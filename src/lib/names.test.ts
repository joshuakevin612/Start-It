import { describe, expect, it } from "vitest";
import { helperName } from "./names";
import { plainAbout } from "./readable";

describe("names of helpers", () => {
  it("says what each one does", () => {
    expect(helperName("lead")).toBe("Planner");
    expect(helperName("maker-2")).toBe("Builder 2");
    expect(helperName("critic")).toBe("Checker");
    expect(helperName("scheduled-3")).toBe("Scheduled helper 3");
    expect(helperName("agent-1")).toBe("Helper 1");
  });
  it("knows the owner, everyone and nobody in particular", () => {
    expect([helperName("user"), helperName("all"), helperName("")]).toEqual(["You", "Everyone", "Any helper"]);
  });
  it("leaves names the owner chose alone", () => {
    expect(helperName("agent:worker")).toBe("Worker");
    expect(helperName("leader")).toBe("Leader");
  });
});

describe("what an activity line was about", () => {
  it("shows words, never internal numbers", () => {
    expect(plainAbout("kanban.create", "Pick a name")).toBe("Pick a name");
    expect(plainAbout("kanban.move", "#12 to verifying")).toBe("to Being checked");
    expect(plainAbout("bay.open", "maker-1 (maker): claude")).toBe("Builder 1");
    expect(plainAbout("relay.send", "all")).toBe("to Everyone");
    expect(plainAbout("tests.run", "e2e-1798312626235")).toBe("");
    expect(plainAbout("venture.create", "v18f4e2ed4a3b2cac001200002460")).toBe("");
  });
});
