import { describe, expect, it } from "vitest";
import { formatQuantity, parseAmount, positionFigures, totalsByCurrency } from "./portfolio";
import type { Quote } from "./types";
import type { DisplayRow } from "./watchlist";

function row(symbol: string, currency: string, price: number, reference: number, quantity?: number, unitCost?: number | null): DisplayRow {
  return {
    item: {
      symbol,
      name: symbol,
      exchange: "X",
      kind: "Stock",
      alerts: [],
      holding: quantity === undefined ? null : { quantity, unitCost: unitCost ?? null },
    },
    quote: { symbol, currency, price, referencePrice: reference } as Quote,
    error: null,
    stale: false,
  };
}

describe("positionFigures", () => {
  it("computes value, period change and gain", () => {
    const f = positionFigures({ quantity: 10, unitCost: 80 }, 100, 95);
    expect(f.value).toBe(1000);
    expect(f.change).toBe(50);
    expect(f.changePercent).toBeCloseTo(5.263, 3);
    expect(f.cost).toBe(800);
    expect(f.gain).toBe(200);
    expect(f.gainPercent).toBe(25);
  });

  it("leaves gain empty without a cost and change empty without a reference", () => {
    const f = positionFigures({ quantity: 2, unitCost: null }, 50, null);
    expect(f.value).toBe(100);
    expect(f.change).toBeNull();
    expect(f.gain).toBeNull();
    expect(f.gainPercent).toBeNull();
  });
});

describe("totalsByCurrency", () => {
  it("adds positions per currency and skips symbols without a position", () => {
    const totals = totalsByCurrency([
      row("A", "USD", 100, 90, 10, 50),
      row("B", "USD", 20, 25, 5, null),
      row("C", "CAD", 10, 10, 3, 12),
      row("D", "USD", 999, 1),
    ]);
    expect(totals.map((t) => t.currency)).toEqual(["USD", "CAD"]);
    const usd = totals[0];
    expect(usd.positions).toBe(2);
    expect(usd.value).toBe(1100);
    expect(usd.change).toBe(75);
    expect(usd.changePercent).toBeCloseTo((75 / 1025) * 100, 6);
    expect(usd.gain).toBe(500);
    expect(usd.gainPercent).toBe(100);
    expect(usd.withoutCost).toBe(1);
    expect(totals[1].gain).toBe(-6);
  });

  it("waits for every period change before showing a total change", () => {
    const loading = { ...row("A", "USD", 100, 90, 1), period: { range: "Year" as const, view: null, error: null } };
    const [usd] = totalsByCurrency([loading, row("B", "USD", 10, 5, 1)]);
    expect(usd.change).toBeNull();
    expect(usd.value).toBe(110);
  });
});

describe("parseAmount and formatQuantity", () => {
  it("reads typed amounts", () => {
    expect(parseAmount(" 1,250.5 ")).toBe(1250.5);
    expect(parseAmount("")).toBeNull();
    expect(parseAmount("abc")).toBeNaN();
  });

  it("formats fractional quantities without trailing zeros", () => {
    expect(formatQuantity(12)).toBe("12");
    expect(formatQuantity(0.01250000)).toBe("0.0125");
    expect(formatQuantity(1500)).toBe("1,500");
  });
});
