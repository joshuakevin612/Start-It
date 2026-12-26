import { describe, expect, it } from "vitest";
import { ago, formatDuration, fromLocalInput, heatmap, lastDays, localDay, percent, toLocalInput , plainSubject } from "./lib";

describe("heatmap", () => {
  const end = "2024-03-12"; // a Tuesday
  const map = heatmap(
    [
      { day: "2024-03-12", count: 8 },
      { day: "2024-03-11", count: 1 },
      { day: "2024-03-10", count: 4 },
    ],
    end,
  );

  it("covers 365 days, Sunday-first columns of 7", () => {
    expect(map.weeks.every((w) => w.length === 7)).toBe(true);
    const cells = map.weeks.flat().filter((c) => c !== null);
    expect(cells).toHaveLength(365);
    expect(cells[cells.length - 1]?.day).toBe(end);
    expect(cells[0]?.day).toBe("2023-03-14");
  });

  it("puts each day in its weekday row", () => {
    const find = (day: string) => {
      for (const [col, week] of map.weeks.entries()) {
        const row = week.findIndex((c) => c?.day === day);
        if (row >= 0) return { col, row };
      }
    };
    expect(find("2024-03-10")?.row).toBe(0); // Sunday
    expect(find("2024-03-12")?.row).toBe(2); // Tuesday
    expect(find("2024-03-12")?.col).toBe(map.weeks.length - 1);
  });

  it("scales levels to the busiest day and leaves empty days at 0", () => {
    const level = (day: string) => map.weeks.flat().find((c) => c?.day === day)?.level;
    expect(map.max).toBe(8);
    expect(level("2024-03-12")).toBe(4);
    expect(level("2024-03-10")).toBe(2);
    expect(level("2024-03-11")).toBe(1);
    expect(level("2024-03-09")).toBe(0);
  });

  it("has no activity and no max when there are no commits", () => {
    const empty = heatmap([], end);
    expect(empty.max).toBe(0);
    expect(empty.weeks.flat().every((c) => c === null || c.level === 0)).toBe(true);
  });

  it("labels months where they start", () => {
    // Names need three columns, or they print on top of each other.
    expect(map.months.every((m, i) => i === 0 || m.col - map.months[i - 1].col >= 3)).toBe(true);
    expect(map.months[0].col).toBeLessThan(3);
    expect(map.months.some((m) => m.label === "Mar" && m.col > 0)).toBe(true);
    expect(new Set(map.months.map((m) => m.col)).size).toBe(map.months.length);
  });
});

describe("formatting", () => {
  it("formats durations", () => {
    expect(formatDuration(450)).toBe("450 ms");
    expect(formatDuration(12_400)).toBe("12 s");
    expect(formatDuration(125_000)).toBe("2 min 5 s");
    expect(formatDuration(3 * 3_600_000 + 5 * 60_000)).toBe("3 h 5 min");
    expect(formatDuration(5 * 86_400_000)).toBe("5 days");
  });

  it("formats relative times", () => {
    const now = 1_000_000_000;
    expect(ago(now - 5_000, now)).toBe("just now");
    expect(ago(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(ago(now - 3 * 3_600_000, now)).toBe("3 hours ago");
    expect(ago(now - 2 * 86_400_000, now)).toBe("2 days ago");
  });

  it("round-trips local date inputs", () => {
    const t = new Date(2024, 2, 5, 14, 30).getTime();
    expect(toLocalInput(t)).toBe("2024-03-05T14:30");
    expect(fromLocalInput("2024-03-05T14:30")).toBe(t);
    expect(fromLocalInput("")).toBeNull();
    expect(localDay(new Date(2024, 0, 9))).toBe("2024-01-09");
  });

  it("never divides by zero", () => {
    expect(percent(1, 0)).toBe(0);
    expect(percent(1, 4)).toBe(25);
  });
});

describe("lastDays", () => {
  it("fills gaps with zero and ends on the given day", () => {
    const out = lastDays([{ day: "2024-03-01", count: 3 }, { day: "2024-02-28", count: 1 }], 4, "2024-03-01");
    expect(out).toEqual([
      { day: "2024-02-27", count: 0 },
      { day: "2024-02-28", count: 1 },
      { day: "2024-02-29", count: 0 },
      { day: "2024-03-01", count: 3 },
    ]);
  });
});

describe("plainSubject", () => {
  it("drops the codes in front and keeps the words", () => {
    expect(plainSubject("feat(ui): add dark mode")).toBe("Add dark mode");
    expect(plainSubject("Fix the login: it hung")).toBe("Fix the login: it hung");
  });
});
