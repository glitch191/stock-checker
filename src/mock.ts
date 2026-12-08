// Browser-only stand-in for the backend, with fictional companies and prices.
// URL options for layout checks: ?count=0|5|30, ?search=text, ?zoom=1.5,
// ?expand=SYMBOL, ?settings=1, ?stale=1, ?warning=1, ?theme=light, ?range=Year,
// ?chart=SYMBOL.

import type { Api } from "./api";
import type { AppEvent, AssetKind, ChartRange, History, Quote, Row, SearchResult, Snapshot, WatchItem } from "./types";

interface Instrument {
  symbol: string;
  name: string;
  exchange: string;
  kind: AssetKind;
  currency: string;
  base: number;
}

const INSTRUMENTS: Instrument[] = [
  { symbol: "ACMA", name: "Acme Analytics Corp.", exchange: "NASDAQ", kind: "Stock", currency: "USD", base: 142.3 },
  { symbol: "QLFD", name: "Quillfield Software Inc.", exchange: "NASDAQ", kind: "Stock", currency: "USD", base: 311.75 },
  { symbol: "HLBK", name: "Harbor Lane Bancorp", exchange: "NYSE", kind: "Stock", currency: "USD", base: 58.12 },
  { symbol: "LGRD", name: "Lumen Grid Clean Energy ETF", exchange: "NYSE Arca", kind: "Etf", currency: "USD", base: 27.44 },
  { symbol: "BORL.TO", name: "Borealis Mining Ltd.", exchange: "TSX", kind: "Stock", currency: "CAD", base: 18.96 },
  { symbol: "MRPL.TO", name: "Maple Ridge Pipelines Inc.", exchange: "TSX", kind: "Stock", currency: "CAD", base: 64.2 },
  { symbol: "TNDR.V", name: "Tundra Rail Systems Corp.", exchange: "TSXV", kind: "Stock", currency: "CAD", base: 2.37 },
  { symbol: "DMC-USD", name: "Demo Coin USD", exchange: "Crypto", kind: "Crypto", currency: "USD", base: 48210 },
  { symbol: "SMPL-USD", name: "Sample Token USD", exchange: "Crypto", kind: "Crypto", currency: "USD", base: 1.284 },
];

function seeded(seed: number): () => number {
  let x = seed || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return ((x >>> 0) % 100000) / 100000;
  };
}

function makeQuote(inst: Instrument, index: number): Quote {
  const rnd = seeded(index * 7919 + inst.symbol.length * 31 + 17);
  const crypto = inst.kind === "Crypto";
  const now = Math.floor(Date.now() / 1000);
  const step = crypto ? 300 : 120;
  const count = crypto ? 288 : 195;
  const points: [number, number][] = [];
  let price = inst.base;
  const drift = (rnd() - 0.5) * 0.0003;
  for (let i = 0; i < count; i++) {
    price *= 1 + drift + (rnd() - 0.5) * 0.0025;
    points.push([now - (count - i) * step, price]);
  }
  const reference = crypto ? points[0][1] : inst.base;
  const values = points.map((p) => p[1]);
  return {
    symbol: inst.symbol,
    name: inst.name,
    currency: inst.currency,
    exchange: inst.exchange,
    kind: inst.kind,
    price,
    referencePrice: reference,
    change: price - reference,
    changePercent: ((price - reference) / reference) * 100,
    dayHigh: Math.max(...values),
    dayLow: Math.min(...values),
    marketState: crypto ? "Always" : index % 4 === 3 ? "Closed" : "Open",
    delayedMinutes: inst.exchange.startsWith("TSX") ? 15 : null,
    priceHint: inst.base < 10 ? 4 : 2,
    points,
    marketTime: now,
  };
}

/** Fictional history ending at the live price, built backwards. */
function makeHistory(quote: Quote, range: ChartRange, detail = false): History {
  if (range === "Day") return { symbol: quote.symbol, range, referencePrice: quote.referencePrice, points: quote.points };
  const day = 86400;
  const spec: Record<Exclude<ChartRange, "Day">, [number, number, number]> = {
    FiveDays: [900, 130, 0.004],
    Month: [3600, 150, 0.006],
    Ytd: [day, 230, 0.012],
    Year: [day, 250, 0.012],
    FiveYears: [7 * day, 260, 0.03],
    All: [30 * day, 240, 0.05],
  };
  let [step, count, sigma] = spec[range];
  if (detail && range === "FiveYears") [step, count, sigma] = [day, 1260, 0.012];
  if (detail && range === "All") [step, count, sigma] = [day, 5000, 0.012];
  const rnd = seeded(quote.symbol.length * 131 + range.length * 977 + Math.round(quote.price));
  const now = quote.marketTime;
  // Large 1Y chart of a stock: hourly bars on weekdays only, like the real
  // source, to check the trading-day scale.
  if (detail && range === "Year" && quote.kind !== "Crypto") {
    const bars: [number, number][] = [];
    let price = quote.price;
    const today = Math.floor(now / day);
    for (let d = 0; d < 365; d++) {
      const weekday = new Date((today - d) * day * 1000).getUTCDay();
      if (weekday === 0 || weekday === 6) continue;
      for (let h = 6; h >= 0; h--) {
        bars.push([(today - d) * day + 14.5 * 3600 + h * 3600, price]);
        price /= 1 + 0.0004 + (rnd() - 0.5) * 0.006;
      }
    }
    bars.reverse();
    return { symbol: quote.symbol, range, referencePrice: bars[0][1], points: bars };
  }
  const points: [number, number][] = [];
  let p = quote.price;
  for (let i = 0; i < count; i++) {
    points.push([now - i * step, p]);
    p /= 1 + sigma * 0.1 + (rnd() - 0.5) * sigma * 2;
  }
  points.reverse();
  return { symbol: quote.symbol, range, referencePrice: points[0][1], points };
}

function watchItem(inst: Instrument, symbol = inst.symbol): WatchItem {
  return { symbol, name: inst.name, exchange: inst.exchange, kind: inst.kind, alerts: [] };
}

export function createMockApi(): Api {
  const params = new URLSearchParams(location.search);
  const count = Number(params.get("count") ?? "5");
  const listeners = new Map<AppEvent, ((payload: unknown) => void)[]>();
  const items: WatchItem[] = [];
  const quotes = new Map<string, Quote>();
  for (let i = 0; i < count; i++) {
    const inst = INSTRUMENTS[i % INSTRUMENTS.length];
    const symbol = i < INSTRUMENTS.length ? inst.symbol : `${inst.symbol.split(/[.-]/)[0]}${i}`;
    const item = watchItem(inst, symbol);
    if (i === 0) item.alerts = [{ id: 1, kind: "PriceAbove", value: Math.round(inst.base * 1.05), armed: true }];
    // Sample positions for ?portfolio=1: one without a cost, one symbol not held.
    if (params.get("portfolio") === "1" && i !== 2) {
      const quantity = inst.kind === "Crypto" ? 0.35 : [12, 40, 0, 150, 25][i % 5];
      item.holding = { quantity, unitCost: i === 3 ? null : Number((inst.base * (i % 2 ? 1.08 : 0.82)).toFixed(2)) };
    }
    items.push(item);
    quotes.set(symbol, { ...makeQuote(inst, i), symbol });
  }
  const settings = {
    version: 1,
    watchlist: items,
    refreshSecs: 15,
    zoom: Number(params.get("zoom") ?? "1.25"),
    pinned: false,
    alertsPaused: false,
    theme: (params.get("theme") === "light" ? "Light" : "Dark") as "Dark" | "Light",
    chartRange: (params.get("range") ?? "Day") as ChartRange,
    portfolioMode: params.get("portfolio") === "1",
  };
  const stale = params.get("stale") === "1";
  let warning: string | null = params.get("warning") === "1" ? "The settings file was damaged and has been reset." : null;
  let autostart = false;

  const snapshot = (): Snapshot => {
    const rows: Row[] = settings.watchlist.map((item) => ({
      item,
      quote: quotes.get(item.symbol) ?? null,
      error: null,
      stale,
    }));
    return {
      settings: structuredClone(settings),
      rows,
      lastUpdate: Math.floor(Date.now() / 1000) - (stale ? 120 : 3),
      stale,
      error: stale ? "Cannot reach Yahoo Finance. Showing the last known prices." : null,
      demo: true,
      settingsWarning: warning,
    };
  };

  const emit = (event: AppEvent, payload: unknown) => {
    for (const h of listeners.get(event) ?? []) h(payload);
  };
  const changed = () => emit("snapshot", snapshot());
  // Lets layout checks play backend events from the console, e.g. __emit("window-hidden").
  (window as unknown as { __emit: typeof emit }).__emit = emit;

  return {
    getSnapshot: async () => snapshot(),
    search: async (query) => {
      await new Promise((r) => setTimeout(r, 120));
      const q = query.toLowerCase();
      return INSTRUMENTS.filter((i) => i.symbol.toLowerCase().includes(q) || i.name.toLowerCase().includes(q)).map(
        (i): SearchResult => ({ symbol: i.symbol, name: i.name, exchange: i.exchange, kind: i.kind }),
      );
    },
    getHistory: async (symbol, range, detail) => {
      await new Promise((r) => setTimeout(r, 150));
      const quote = quotes.get(symbol);
      if (!quote) throw `No data found for ${symbol}.`;
      return makeHistory(quote, range, detail);
    },
    addSymbol: async (item) => {
      if (settings.watchlist.some((i) => i.symbol === item.symbol)) throw `${item.symbol} is already in your watchlist.`;
      if (settings.watchlist.length >= 30) throw "The watchlist is limited to 30 symbols. Remove one to add another.";
      settings.watchlist.push({ ...item, alerts: [] });
      const inst = INSTRUMENTS.find((i) => i.symbol === item.symbol);
      if (inst) quotes.set(item.symbol, makeQuote(inst, settings.watchlist.length));
      changed();
    },
    removeSymbol: async (symbol) => {
      settings.watchlist = settings.watchlist.filter((i) => i.symbol !== symbol);
      changed();
    },
    moveSymbol: async (symbol, toIndex) => {
      const from = settings.watchlist.findIndex((i) => i.symbol === symbol);
      if (from < 0) return;
      const [item] = settings.watchlist.splice(from, 1);
      settings.watchlist.splice(Math.min(toIndex, settings.watchlist.length), 0, item);
      changed();
    },
    setHolding: async (symbol, holding) => {
      const item = settings.watchlist.find((i) => i.symbol === symbol);
      if (item) item.holding = holding;
      changed();
    },
    setAlerts: async (symbol, rules) => {
      const item = settings.watchlist.find((i) => i.symbol === symbol);
      if (item) item.alerts = rules.map((r, i) => ({ id: r.id ?? 100 + i, kind: r.kind, value: r.value, armed: true }));
      changed();
    },
    updateSettings: async (patch) => {
      Object.assign(settings, patch);
      if (patch.pinned !== undefined) emit("pinned-changed", patch.pinned);
    },
    getAutostart: async () => autostart,
    setAutostart: async (enabled) => (autostart = enabled),
    refreshNow: async () => changed(),
    hideWindow: async () => {},
    fitWindow: async (_w, h) => h,
    frontendReady: async () => {},
    dismissWarning: async () => {
      warning = null;
    },
    getDiagnostics: async () => ({ lastLatencyMs: 184, okCount: 42, errorCount: 0, nextRefreshIn: 9 }),
    getVersion: async () => "0.1.0",
    on: (event, handler) => {
      const list = listeners.get(event) ?? [];
      list.push(handler as (payload: unknown) => void);
      listeners.set(event, list);
    },
  };
}
