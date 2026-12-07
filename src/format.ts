// Number, time and label formatting (English, en-CA conventions).

import type { AlertKind, AssetKind, MarketState, Quote } from "./types";

const formatters = new Map<number, Intl.NumberFormat>();

/** Decimals for a price: the source hint, at least 2. */
export function decimalsFor(priceHint: number): number {
  return Math.min(Math.max(priceHint, 2), 8);
}

export function formatNumber(value: number, decimals: number): string {
  let f = formatters.get(decimals);
  if (!f) {
    f = new Intl.NumberFormat("en-CA", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    formatters.set(decimals, f);
  }
  return f.format(value);
}

export function formatPrice(value: number, priceHint: number): string {
  return formatNumber(value, decimalsFor(priceHint));
}

export function formatSigned(value: number, decimals: number): string {
  const text = formatNumber(Math.abs(value), decimals);
  if (value > 0) return `+${text}`;
  if (value < 0) return `-${text}`;
  return text;
}

/** "+1.20 (+0.66%)" */
export function formatChange(q: Pick<Quote, "change" | "changePercent" | "priceHint">): string {
  return `${formatSigned(q.change, decimalsFor(q.priceHint))} (${formatSigned(q.changePercent, 2)}%)`;
}

export type Direction = "up" | "down" | "flat";

export function direction(change: number): Direction {
  if (change > 0) return "up";
  if (change < 0) return "down";
  return "flat";
}

export function arrow(dir: Direction): string {
  return dir === "up" ? "▲" : dir === "down" ? "▼" : "●";
}

const timeFormat = new Intl.DateTimeFormat("en-CA", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

export function formatTime(unixSeconds: number): string {
  return timeFormat.format(new Date(unixSeconds * 1000));
}

export function marketLabel(state: MarketState): string {
  switch (state) {
    case "Pre":
      return "Pre-market";
    case "Post":
      return "After hours";
    case "Closed":
      return "Closed";
    case "Always":
      return "24h";
    default:
      return "Open";
  }
}

export function kindLabel(kind: AssetKind): string {
  return kind === "Etf" ? "ETF" : kind;
}

export const ALERT_KINDS: { kind: AlertKind; label: string }[] = [
  { kind: "PriceAbove", label: "Price at or above" },
  { kind: "PriceBelow", label: "Price at or below" },
  { kind: "ChangeAbove", label: "Day change % at or above" },
  { kind: "ChangeBelow", label: "Day change % at or below" },
];

export function isPercentAlert(kind: AlertKind): boolean {
  return kind === "ChangeAbove" || kind === "ChangeBelow";
}
