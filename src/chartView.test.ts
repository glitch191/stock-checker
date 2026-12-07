import { describe, expect, it } from "vitest";
import { chartGeometry, formatAxisDate, formatPointDate, isIntradayPoint, nearestIndex, sessionXs } from "./chartView";

describe("chartGeometry", () => {
  it("spans the width and keeps the reference in range", () => {
    const g = chartGeometry(
      [
        [0, 10],
        [50, 20],
        [400, 15],
      ],
      5,
      false,
    )!;
    expect(g.xs[0]).toBe(0);
    expect(g.xs[2]).toBe(100);
    expect(g.xs[1]).toBeCloseTo(12.5);
    expect(g.lo).toBe(5);
    expect(g.hi).toBe(20);
    // Highest value at the top padding, the reference at the bottom one.
    expect(g.ys[1]).toBeCloseTo(6);
    expect(g.referenceY).toBeCloseTo(94);
  });

  it("spaces points evenly when asked", () => {
    const g = chartGeometry(
      [
        [0, 1],
        [10, 2],
        [1000, 3],
      ],
      1,
      true,
    )!;
    expect(g.xs).toEqual([0, 50, 100]);
  });

  it("needs two points", () => {
    expect(chartGeometry([[0, 1]], 1, false)).toBeNull();
  });
});

describe("sessionXs", () => {
  it("gives every day the same width, whatever its number of points", () => {
    const day = 86400;
    const open = 14.5 * 3600;
    const xs = sessionXs([
      [0 * day + open, 1],
      // Weekend skipped: the next day still comes right after.
      [3 * day + open, 1],
      [4 * day + open, 1],
      [4 * day + open + 3600, 1],
      [4 * day + open + 7200, 1],
      [4 * day + open + 10800, 1],
      [5 * day + open, 1],
    ]);
    expect(xs.map((x) => Math.round(x * 100) / 100)).toEqual([0, 33.33, 66.67, 75, 83.33, 91.67, 100]);
  });
});

describe("nearestIndex", () => {
  const xs = [0, 10, 20, 30];
  it("finds the closest point", () => {
    expect(nearestIndex(xs, -5)).toBe(0);
    expect(nearestIndex(xs, 14)).toBe(1);
    expect(nearestIndex(xs, 16)).toBe(2);
    expect(nearestIndex(xs, 99)).toBe(3);
  });
});

describe("isIntradayPoint", () => {
  it("tells hourly points from daily ones in mixed data", () => {
    const day = 86400;
    const points: [number, number][] = [
      [0, 1],
      [day, 1],
      [2 * day, 1],
      [2 * day + 3600, 1],
    ];
    expect(isIntradayPoint(points, 0)).toBe(false);
    expect(isIntradayPoint(points, 1)).toBe(false);
    expect(isIntradayPoint(points, 2)).toBe(true);
    expect(isIntradayPoint(points, 3)).toBe(true);
  });
});

describe("dates", () => {
  const t = Date.UTC(2026, 2, 12, 16, 0) / 1000;
  it("shows the day for daily periods and the year on long ones", () => {
    expect(formatPointDate(t, "Year", false)).toMatch(/2026/);
    expect(formatPointDate(t, "Year", false)).not.toMatch(/:/);
    expect(formatPointDate(t, "Year", true)).toMatch(/:/);
    expect(formatAxisDate(t, "All")).toMatch(/2026/);
  });
});
