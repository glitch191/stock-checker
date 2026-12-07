// Chart periods: the selector choices, a small cache of price histories and
// the change over a period computed from a history and the live quote.

import type { Api } from "./api";
import type { ChartRange, History, Quote } from "./types";

export const RANGES: { id: ChartRange; label: string; title: string }[] = [
  { id: "Day", label: "1D", title: "Today (last 24 hours for cryptocurrencies)" },
  { id: "FiveDays", label: "5D", title: "Last 5 days" },
  { id: "Month", label: "1M", title: "Last month" },
  { id: "Ytd", label: "YTD", title: "Since the start of the year" },
  { id: "Year", label: "1Y", title: "Last year" },
  { id: "FiveYears", label: "5Y", title: "Last 5 years" },
  { id: "All", label: "All", title: "All available history" },
];

export function rangeLabel(range: ChartRange): string {
  return RANGES.find((r) => r.id === range)?.label ?? "1D";
}

/** How long a history stays fresh, in milliseconds. */
const FRESH_MS: Record<ChartRange, number> = {
  Day: 0,
  FiveDays: 5 * 60_000,
  Month: 15 * 60_000,
  Ytd: 60 * 60_000,
  Year: 60 * 60_000,
  FiveYears: 6 * 60 * 60_000,
  All: 6 * 60 * 60_000,
};
const RETRY_MS = 60_000;
/** Parallel requests, kept low to stay polite with the data source. */
const CONCURRENCY = 3;

export interface HistoryEntry {
  history: History | null;
  error: string | null;
  at: number;
}

export class HistoryStore {
  private cache = new Map<string, HistoryEntry>();
  private queue: { symbol: string; range: ChartRange; detail: boolean }[] = [];
  private pending = new Set<string>();
  private running = 0;

  constructor(
    private readonly api: Api,
    private readonly onUpdate: () => void,
  ) {}

  /** Cached history, if any; schedules a fetch when it is missing or old. */
  get(symbol: string, range: ChartRange, detail = false): HistoryEntry | undefined {
    const key = keyOf(symbol, range, detail);
    const entry = this.cache.get(key);
    const age = entry ? Date.now() - entry.at : Infinity;
    const limit = entry?.error && !entry.history ? RETRY_MS : FRESH_MS[range];
    if (age > limit && !this.pending.has(key)) {
      this.pending.add(key);
      // The large chart is what the user is looking at: fetch it first.
      if (detail) this.queue.unshift({ symbol, range, detail });
      else this.queue.push({ symbol, range, detail });
      this.pump();
    }
    return entry;
  }

  /** Drops queued requests for other periods after the user picks a new one. */
  focus(range: ChartRange): void {
    this.queue = this.queue.filter((q) => {
      if (q.range === range) return true;
      this.pending.delete(keyOf(q.symbol, q.range, q.detail));
      return false;
    });
  }

  private pump(): void {
    while (this.running < CONCURRENCY && this.queue.length > 0) {
      const { symbol, range, detail } = this.queue.shift()!;
      const key = keyOf(symbol, range, detail);
      this.running++;
      this.api
        .getHistory(symbol, range, detail)
        .then(
          (history) => ({ history, error: null }),
          (err) => ({ history: this.cache.get(key)?.history ?? null, error: String(err) }),
        )
        .then((result) => {
          this.cache.set(key, { ...result, at: Date.now() });
          this.pending.delete(key);
          this.running--;
          this.onUpdate();
          this.pump();
        });
    }
  }
}

function keyOf(symbol: string, range: ChartRange, detail: boolean): string {
  return `${range}|${detail ? "d" : ""}|${symbol}`;
}

export interface PeriodView {
  points: [number, number][];
  reference: number;
  change: number;
  changePercent: number;
  low: number;
  high: number;
}

/**
 * Joins a history with the live price: the last bar takes the live price, or a
 * point is added when the quote is newer than the bar after the last one.
 */
export function periodView(quote: Pick<Quote, "price" | "marketTime">, history: History): PeriodView | null {
  const points = history.points.slice();
  const n = points.length;
  if (n === 0) return null;
  const last = points[n - 1];
  const step = n >= 2 ? last[0] - points[n - 2][0] : 0;
  if (step > 0 && quote.marketTime >= last[0] + step) points.push([quote.marketTime, quote.price]);
  else points[n - 1] = [last[0], quote.price];
  let low = Infinity;
  let high = -Infinity;
  for (const [, v] of points) {
    if (v < low) low = v;
    if (v > high) high = v;
  }
  const reference = history.referencePrice;
  const change = quote.price - reference;
  return {
    points,
    reference,
    change,
    changePercent: reference !== 0 ? (change / reference) * 100 : 0,
    low,
    high,
  };
}
