import { describe, expect, it } from "vitest";
import { decimalsFor, formatChange, formatPrice, formatSigned, marketLabel } from "./format";
import { sparkGeometry } from "./sparkline";
import { clampZoom, stepZoom, windowWidth } from "./zoom";

describe("format", () => {
  it("formats prices with thousands separators and source decimals", () => {
    expect(formatPrice(48210.5, 2)).toBe("48,210.50");
    expect(formatPrice(1.28413, 4)).toBe("1.2841");
    expect(decimalsFor(0)).toBe(2);
  });

  it("signs changes", () => {
    expect(formatSigned(1.2, 2)).toBe("+1.20");
    expect(formatSigned(-0.456, 2)).toBe("-0.46");
    expect(formatSigned(0, 2)).toBe("0.00");
    expect(formatChange({ change: 8.04, changePercent: 3.988, priceHint: 2 })).toBe("+8.04 (+3.99%)");
  });

  it("uses only plain hyphens", () => {
    const text = formatChange({ change: -2, changePercent: -1, priceHint: 2 });
    expect(text).not.toMatch(new RegExp("[\u2013\u2014]"));
  });

  it("labels market states", () => {
    expect(marketLabel("Post")).toBe("After hours");
    expect(marketLabel("Always")).toBe("24h");
  });
});

describe("sparkline", () => {
  it("fits points and reference line in the box", () => {
    const g = sparkGeometry(
      [
        [0, 10],
        [50, 12],
        [100, 11],
      ],
      9,
      64,
      24,
      0,
    );
    expect(g.line.startsWith("M0.00 ")).toBe(true);
    expect(g.line).toContain("L64.00 ");
    expect(g.referenceY).toBe(24);
  });

  it("returns an empty path for less than two points", () => {
    expect(sparkGeometry([[0, 1]], null, 64, 24).line).toBe("");
  });

  it("handles a flat series", () => {
    const g = sparkGeometry(
      [
        [0, 5],
        [1, 5],
      ],
      5,
      64,
      24,
    );
    expect(g.line).not.toContain("NaN");
  });
});

describe("zoom", () => {
  it("clamps between 100 % and 200 %", () => {
    expect(clampZoom(0.5)).toBe(1);
    expect(clampZoom(3)).toBe(2);
    expect(clampZoom(Number.NaN)).toBe(1.25);
  });

  it("steps through levels", () => {
    expect(stepZoom(1.25, 1)).toBe(1.5);
    expect(stepZoom(1.25, -1)).toBe(1.1);
    expect(stepZoom(2, 1)).toBe(2);
    expect(stepZoom(1, -1)).toBe(1);
  });

  it("computes window width", () => {
    expect(windowWidth(1)).toBe(400);
    expect(windowWidth(1.25)).toBe(500);
  });
});
