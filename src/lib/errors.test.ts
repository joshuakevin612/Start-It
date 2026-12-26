import { describe, expect, it } from "vitest";
import { plainError } from "./errors";

describe("plainError", () => {
  it("keeps readable messages as they are", () => {
    expect(plainError("Pick a time in the future.")).toEqual({ message: "Pick a time in the future.", details: null });
  });
  it("explains refused keys and keeps the original", () => {
    const e = plainError("provider returned 401 Unauthorized: {\"error\":\"invalid x-api-key\"}");
    expect(e.message).toMatch(/Keys page/);
    expect(e.details).toContain("401");
  });
  it("explains network failures", () => {
    expect(plainError("error sending request for url (https://x)").message).toMatch(/internet/);
  });
  it("falls back to a generic sentence with details", () => {
    const e = plainError("thread 'x' panicked at src/a.rs:1:2\nboom");
    expect(e.message).toMatch(/did not work/);
    expect(e.details).toContain("panicked");
  });
  it("uses the words on screen for the backend's own", () => {
    expect(plainError("choose between 1 and 15 commits").message).toBe("Choose between 1 and 15 saved versions.");
    expect(plainError("a team is already running; close its helpers first").details).toBeNull();
    expect(plainError('"my brief.txt" already exists').message).toBe('"my brief.txt" already exists.');
    expect(plainError("the venture has no brief").message).toBe("Describe your idea first, on the Idea page.");
  });
  it("handles empty input", () => {
    expect(plainError("").details).toBeNull();
  });
});
