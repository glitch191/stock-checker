// Portfolio figures: market value, change over the selected period and gain
// against the average cost, per position and per currency (no conversion).

import type { Holding } from "./types";
import type { DisplayRow } from "./watchlist";

export interface PositionFigures {
  value: number;
  /** Value change over the selected period, null while its history loads. */
  change: number | null;
  changePercent: number | null;
  cost: number | null;
  gain: number | null;
  gainPercent: number | null;
}

export function positionFigures(holding: Holding, price: number, reference: number | null): PositionFigures {
  const value = holding.quantity * price;
  const start = reference === null ? null : holding.quantity * reference;
  const change = start === null ? null : value - start;
  const cost = holding.unitCost === null || holding.unitCost === undefined ? null : holding.quantity * holding.unitCost;
  const gain = cost === null ? null : value - cost;
  return {
    value,
    change,
    changePercent: change !== null && start ? (change / start) * 100 : change === null ? null : 0,
    cost,
    gain,
    gainPercent: gain !== null && cost ? (gain / cost) * 100 : gain === null ? null : 0,
  };
}

/** Figures of a row in portfolio mode, or null without a position or a price. */
export function rowFigures(row: DisplayRow): PositionFigures | null {
  const holding = row.item.holding;
  const quote = row.quote;
  if (!holding || !quote) return null;
  let reference: number | null = quote.referencePrice;
  if (row.period) reference = row.period.view ? row.period.view.reference : null;
  return positionFigures(holding, quote.price, reference);
}

export interface CurrencyTotal {
  currency: string;
  positions: number;
  value: number;
  /** Null until every position's period change is known. */
  change: number | null;
  changePercent: number | null;
  /** Over the positions with an average cost; null when none has one. */
  gain: number | null;
  gainPercent: number | null;
  withoutCost: number;
}

export function totalsByCurrency(rows: DisplayRow[]): CurrencyTotal[] {
  const groups = new Map<string, { total: CurrencyTotal; start: number; cost: number; missingChange: boolean }>();
  for (const row of rows) {
    const f = rowFigures(row);
    if (!f || !row.quote) continue;
    const currency = row.quote.currency;
    let g = groups.get(currency);
    if (!g) {
      g = {
        total: { currency, positions: 0, value: 0, change: 0, changePercent: 0, gain: null, gainPercent: null, withoutCost: 0 },
        start: 0,
        cost: 0,
        missingChange: false,
      };
      groups.set(currency, g);
    }
    const t = g.total;
    t.positions += 1;
    t.value += f.value;
    if (f.change === null) g.missingChange = true;
    else {
      t.change = (t.change ?? 0) + f.change;
      g.start += f.value - f.change;
    }
    if (f.gain === null || f.cost === null) t.withoutCost += 1;
    else {
      t.gain = (t.gain ?? 0) + f.gain;
      g.cost += f.cost;
    }
  }
  const out: CurrencyTotal[] = [];
  for (const g of groups.values()) {
    const t = g.total;
    if (g.missingChange) {
      t.change = null;
      t.changePercent = null;
    } else {
      t.changePercent = g.start ? ((t.change ?? 0) / g.start) * 100 : 0;
    }
    if (t.gain !== null) t.gainPercent = g.cost ? (t.gain / g.cost) * 100 : 0;
    out.push(t);
  }
  // Largest holdings first.
  return out.sort((a, b) => b.value - a.value);
}

/** Parses a quantity or a cost typed by the user ("1,250.5", " 3 "). */
export function parseAmount(text: string): number | null {
  const raw = text.trim().replace(/[,\s]/g, "");
  if (raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : NaN;
}

const quantityFormat = new Intl.NumberFormat("en-CA", { maximumFractionDigits: 8 });

export function formatQuantity(value: number): string {
  return quantityFormat.format(value);
}
