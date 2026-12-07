import { describe, expect, it } from "vitest";
import { periodView, rangeLabel } from "./periods";
import type { History } from "./types";

const DAY = 86400;
const history: History = {
  symbol: "X",
  range: "Year",
  referencePrice: 100,
  points: [
    [10 * DAY, 100],
    [11 * DAY, 110],
    [12 * DAY, 90],
  ],
};

describe("periodView", () => {
  it("replaces the last bar with the live price within the same bar", () => {
    const v = periodView({ price: 120, marketTime: 12 * DAY + 3600 }, history)!;
    expect(v.points).toHaveLength(3);
    expect(v.points[2]).toEqual([12 * DAY, 120]);
    expect(v.change).toBe(20);
    expect(v.changePercent).toBe(20);
    expect(v.high).toBe(120);
    expect(v.low).toBe(100);
  });

  it("adds a point when the quote is past the next bar", () => {
    const v = periodView({ price: 80, marketTime: 13 * DAY + 60 }, history)!;
    expect(v.points).toHaveLength(4);
    expect(v.points[3]).toEqual([13 * DAY + 60, 80]);
    expect(v.change).toBe(-20);
    expect(v.low).toBe(80);
  });

  it("does not change the history it was given", () => {
    periodView({ price: 1, marketTime: 12 * DAY }, history);
    expect(history.points[2]).toEqual([12 * DAY, 90]);
  });

  it("returns null without points", () => {
    expect(periodView({ price: 1, marketTime: 0 }, { ...history, points: [] })).toBeNull();
  });
});

describe("rangeLabel", () => {
  it("gives the short labels", () => {
    expect(rangeLabel("Ytd")).toBe("YTD");
    expect(rangeLabel("FiveYears")).toBe("5Y");
  });
});
