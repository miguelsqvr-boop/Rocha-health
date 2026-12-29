import { describe, expect, it } from "vitest";
import { dateLabels } from "./chart-labels";

/** Dates placed by time across the width, as the chart does. */
function labels(dates: string[], width = 320) {
  const t = dates.map((d) => Date.parse(d));
  const span = t.at(-1)! - t[0];
  return dateLabels(dates.map((date, i) => ({ date, x: span ? ((t[i] - t[0]) / span) * width : width / 2 })), width);
}

describe("dates under a chart", () => {
  it("joins dates that would be written on top of each other", () => {
    expect(labels(["2024-12-10", "2025-02-14", "2026-10-22", "2026-11-22"])).toEqual([
      { text: "Dec 24 – Feb 25", x: 0, anchor: "start" },
      { text: "Oct – Nov 26", x: 320, anchor: "end" },
    ]);
  });
  it("keeps every date that has room, and writes a repeated month once", () => {
    expect(labels(["2024-01-10", "2025-01-10", "2026-01-10"]).map((l) => l.text)).toEqual(["Jan 24", "Jan 25", "Jan 26"]);
    expect(labels(["2024-01-10", "2026-01-02", "2026-01-20"]).map((l) => l.text)).toEqual(["Jan 24", "Jan 26"]);
    expect(labels(["2026-01-10"])).toEqual([{ text: "Jan 26", x: 160, anchor: "middle" }]);
    expect(labels([])).toEqual([]);
  });
  it("never overlaps or leaves the chart, however the dates fall", () => {
    const day = (n: number) => new Date(Date.UTC(2024, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
    for (const width of [200, 320, 700]) {
      for (let a = 0; a <= 1000; a += 25) {
        for (let b = a; b <= 1000; b += 25) {
          const boxes = labels([day(0), day(a), day(b), day(1000)], width).map(({ text, x, anchor }) => {
            const size = text.length * 6.5;
            const left = anchor === "start" ? x : anchor === "end" ? x - size : x - size / 2;
            return [left, left + size];
          });
          expect(boxes[0][0]).toBeGreaterThanOrEqual(0);
          expect(boxes.at(-1)![1]).toBeLessThanOrEqual(width);
          boxes.slice(1).forEach(([left], i) => expect(left).toBeGreaterThan(boxes[i][1]));
        }
      }
    }
  });
});
