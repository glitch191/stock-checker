// Large chart for one symbol over the selected period. Moving the pointer (or
// the arrow keys) over the chart shows the price and date of each point.

import { arrow, direction, formatChange, formatPrice, formatTime, marketLabel } from "./format";
import { icon } from "./icons";
import { rangeLabel } from "./periods";
import type { ChartRange, Quote } from "./types";

export interface ChartData {
  quote: Quote;
  range: ChartRange;
  /** Empty while the history loads or when it is unavailable. */
  points: [number, number][];
  reference: number;
  /**
   * Multi-day periods: every trading day gets the same width and its points
   * share it evenly, so nights and weekends take no room. Otherwise time scale.
   */
  evenly: boolean;
  error: string | null;
}

export interface ChartGeometry {
  /** Horizontal positions in percent of the width, ascending. */
  xs: number[];
  /** Vertical positions in percent of the height (0 is the top). */
  ys: number[];
  lo: number;
  hi: number;
  referenceY: number;
}

const PAD = 6; // percent of the height kept free above and below the line
const DAY = 86400;

/**
 * Horizontal positions on a trading-day scale: one unit per calendar day that
 * has data (UTC, which keeps North American sessions on one day), split evenly
 * between that day's points. Daily and hourly points can be mixed.
 */
export function sessionXs(points: [number, number][]): number[] {
  const n = points.length;
  const xs: number[] = [];
  let unit = 0;
  for (let i = 0; i < n; ) {
    const day = Math.floor(points[i][0] / DAY);
    let j = i;
    while (j < n && Math.floor(points[j][0] / DAY) === day) j++;
    const k = j - i;
    for (let m = 0; m < k; m++) xs.push(unit + m / k);
    unit++;
    i = j;
  }
  const max = xs[n - 1] || 1;
  return xs.map((x) => (x / max) * 100);
}

export function chartGeometry(points: [number, number][], reference: number, evenly: boolean): ChartGeometry | null {
  const n = points.length;
  if (n < 2) return null;
  let lo = reference;
  let hi = reference;
  for (const [, v] of points) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const span = hi - lo || Math.abs(hi) * 0.01 || 1;
  const t0 = points[0][0];
  const tSpan = points[n - 1][0] - t0 || 1;
  const y = (v: number) => PAD + (1 - (v - lo) / span) * (100 - 2 * PAD);
  return {
    xs: evenly ? sessionXs(points) : points.map(([t]) => ((t - t0) / tSpan) * 100),
    ys: points.map(([, v]) => y(v)),
    lo,
    hi,
    referenceY: y(reference),
  };
}

/** Index of the point closest to `x` in the ascending list `xs`. */
export function nearestIndex(xs: number[], x: number): number {
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  return Math.abs(xs[hi] - x) < Math.abs(xs[lo] - x) ? hi : lo;
}

/**
 * Date of a point: the time alone on 1D, the date with the time for
 * intraday points (hourly or finer), the date alone for daily points.
 */
export function formatPointDate(t: number, range: ChartRange, intraday: boolean): string {
  const d = new Date(t * 1000);
  const time = d.toLocaleTimeString("en-CA", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (range === "Day") return time;
  const date = d.toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  return intraday ? `${date}, ${time}` : date;
}

/** Whether a point is part of intraday data: a neighbor closer than 20 hours. */
export function isIntradayPoint(points: [number, number][], i: number): boolean {
  const near = (j: number) => j >= 0 && j < points.length && Math.abs(points[j][0] - points[i][0]) < 20 * 3600;
  return near(i - 1) || near(i + 1);
}

/** Short date for the horizontal axis. */
export function formatAxisDate(t: number, range: ChartRange): string {
  const d = new Date(t * 1000);
  if (range === "Day") return d.toLocaleTimeString("en-CA", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (range === "FiveYears" || range === "All") return d.toLocaleDateString("en-CA", { month: "short", year: "numeric" });
  return d.toLocaleDateString("en-CA", { month: "short", day: "numeric" });
}

const SVG_W = 1000;
const SVG_H = 300;

export class ChartView {
  readonly root: HTMLElement;
  symbol: string | null = null;
  private data: ChartData | null = null;
  private geometry: ChartGeometry | null = null;
  private cursor: number | null = null;
  private lastKey = "";

  private readonly sym: HTMLElement;
  private readonly name: HTMLElement;
  private readonly price: HTMLElement;
  private readonly currency: HTMLElement;
  private readonly change: HTMLElement;
  private readonly when: HTMLElement;
  private readonly box: HTMLElement;
  private readonly line: SVGPathElement;
  private readonly area: SVGPathElement;
  private readonly base: HTMLElement;
  private readonly hair: HTMLElement;
  private readonly dot: HTMLElement;
  private readonly yLabels: HTMLElement;
  private readonly xLabels: HTMLElement;
  private readonly status: HTMLElement;
  private readonly facts: HTMLElement;

  constructor(onBack: () => void) {
    this.root = document.createElement("section");
    this.root.className = "chart-view";
    this.root.setAttribute("aria-label", "Chart");
    this.root.innerHTML = `
      <div class="chart-head">
        <button type="button" class="button back">${icon("back")}<span>Back</span></button>
        <div class="chart-id"><span class="sym"></span><span class="name"></span></div>
      </div>
      <div class="chart-readout">
        <div class="chart-price"><span class="value"></span> <span class="currency"></span></div>
        <div class="chart-change"></div>
        <div class="chart-when"></div>
      </div>
      <div class="chart-box" tabindex="0" role="img">
        <svg viewBox="0 0 ${SVG_W} ${SVG_H}" preserveAspectRatio="none" aria-hidden="true">
          <path class="chart-area"></path>
          <path class="chart-line"></path>
        </svg>
        <div class="chart-base"></div>
        <div class="chart-hair" hidden></div>
        <div class="chart-dot" hidden></div>
        <div class="chart-y"></div>
        <div class="chart-status"></div>
      </div>
      <div class="chart-x"></div>
      <dl class="facts chart-facts"></dl>`;
    const q = <T extends Element>(s: string) => this.root.querySelector<T>(s)!;
    this.sym = q(".sym");
    this.name = q(".name");
    this.price = q(".chart-price .value");
    this.currency = q(".chart-price .currency");
    this.change = q(".chart-change");
    this.when = q(".chart-when");
    this.box = q(".chart-box");
    this.line = q(".chart-line");
    this.area = q(".chart-area");
    this.base = q(".chart-base");
    this.hair = q(".chart-hair");
    this.dot = q(".chart-dot");
    this.yLabels = q(".chart-y");
    this.xLabels = q(".chart-x");
    this.status = q(".chart-status");
    this.facts = q(".chart-facts");

    q(".back").addEventListener("click", onBack);
    this.box.addEventListener("pointermove", (e) => this.onPointer(e));
    this.box.addEventListener("pointerdown", (e) => this.onPointer(e));
    this.box.addEventListener("pointerleave", () => this.setCursor(null));
    this.box.addEventListener("blur", () => this.setCursor(null));
    this.box.addEventListener("keydown", (e) => this.onKey(e));
  }

  focus(): void {
    this.box.focus({ preventScroll: true });
  }

  open(symbol: string): void {
    if (this.symbol !== symbol) {
      this.symbol = symbol;
      this.cursor = null;
      this.lastKey = "";
    }
  }

  update(data: ChartData): void {
    this.data = data;
    const { quote, points, range } = data;
    this.sym.textContent = quote.symbol;
    this.name.textContent = quote.name;
    this.name.title = quote.name;

    const first = points[0];
    const last = points[points.length - 1];
    const key = `${range}:${points.length}:${first?.[0]}:${last?.[0]}:${last?.[1]}:${data.reference}:${data.evenly}`;
    if (key !== this.lastKey) {
      if (this.lastKey.split(":")[0] !== range) this.cursor = null;
      this.lastKey = key;
      this.drawChart();
    }
    if (this.cursor !== null && this.cursor >= points.length) this.cursor = null;
    this.status.textContent = points.length >= 2 ? "" : data.error ? `History unavailable: ${data.error}` : "Loading the history...";
    this.renderReadout();
    this.renderFacts();
  }

  private drawChart(): void {
    const data = this.data!;
    const g = chartGeometry(data.points, data.reference, data.evenly);
    this.geometry = g;
    const visible = g !== null;
    this.base.hidden = !visible;
    if (!g) {
      this.line.setAttribute("d", "");
      this.area.setAttribute("d", "");
      this.yLabels.innerHTML = "";
      this.xLabels.innerHTML = "";
      this.box.setAttribute("aria-label", "Chart loading");
      return;
    }
    const sx = SVG_W / 100;
    const sy = SVG_H / 100;
    let d = "";
    for (let i = 0; i < g.xs.length; i++) d += `${i ? "L" : "M"}${(g.xs[i] * sx).toFixed(1)} ${(g.ys[i] * sy).toFixed(1)}`;
    this.line.setAttribute("d", d);
    this.area.setAttribute("d", `${d}L${SVG_W} ${SVG_H}L0 ${SVG_H}Z`);
    this.base.style.top = `${g.referenceY}%`;

    const hint = data.quote.priceHint;
    const yFor = (v: number) => 6 + (1 - (v - g.lo) / (g.hi - g.lo || 1)) * 88;
    const ticks = [g.hi, (g.hi + g.lo) / 2, g.lo];
    this.yLabels.innerHTML = ticks
      .map((v) => `<span style="top:${yFor(v).toFixed(2)}%">${formatPrice(v, hint)}</span>`)
      .join("");

    const n = data.points.length;
    const picks = [0, Math.floor((n - 1) / 2), n - 1];
    this.xLabels.innerHTML = picks
      .map((i, k) => `<span class="${["start", "mid", "end"][k]}">${formatAxisDate(data.points[i][0], data.range)}</span>`)
      .join("");
    this.box.setAttribute(
      "aria-label",
      `${data.quote.symbol} over ${rangeLabel(data.range)}, from ${formatPrice(data.points[0][1], hint)} to ${formatPrice(data.points[n - 1][1], hint)}. Use the arrow keys to read each point.`,
    );
  }

  private renderReadout(): void {
    const data = this.data!;
    const { quote, points, range, reference } = data;
    const hint = quote.priceHint;
    // The line color follows the whole period, not the point under the pointer.
    this.root.dataset.dir = direction(quote.price - reference);
    const at = this.cursor !== null ? points[this.cursor] : null;
    const price = at ? at[1] : quote.price;
    const change = price - reference;
    const changePercent = reference ? (change / reference) * 100 : 0;
    const dir = direction(change);
    this.price.textContent = formatPrice(price, hint);
    this.currency.textContent = quote.currency;
    const label = range === "Day" ? (quote.kind === "Crypto" ? "24h" : "today") : rangeLabel(range);
    this.change.textContent = `${arrow(dir)} ${formatChange({ change, changePercent, priceHint: hint })} ${at ? "since start" : label}`;
    this.change.dataset.dir = dir;
    this.when.textContent = at
      ? formatPointDate(at[0], range, isIntradayPoint(points, this.cursor!))
      : `${marketLabel(quote.marketState)}, last trade ${formatTime(quote.marketTime)}`;

    const g = this.geometry;
    const show = at !== null && g !== null;
    this.hair.hidden = !show;
    this.dot.hidden = !show;
    if (show) {
      const x = `${g.xs[this.cursor!]}%`;
      this.hair.style.left = x;
      this.dot.style.left = x;
      this.dot.style.top = `${g.ys[this.cursor!]}%`;
    }
  }

  private renderFacts(): void {
    const { quote, points, range, reference } = this.data!;
    const hint = quote.priceHint;
    const entries: [string, string][] = [];
    if (points.length >= 2) {
      const values = points.map((p) => p[1]);
      const label = range === "Day" ? (quote.kind === "Crypto" ? "24h" : "Day") : rangeLabel(range);
      entries.push([`${label} low`, formatPrice(Math.min(...values), hint)]);
      entries.push([`${label} high`, formatPrice(Math.max(...values), hint)]);
      entries.push([range === "Day" ? (quote.kind === "Crypto" ? "Price 24h ago" : "Previous close") : `${label} start`, formatPrice(reference, hint)]);
    }
    entries.push(["Market", `${quote.exchange}${quote.delayedMinutes ? `, delayed ${quote.delayedMinutes} min` : ""}`]);
    const html = entries.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
    if (this.facts.innerHTML !== html) this.facts.innerHTML = html;
  }

  private setCursor(index: number | null): void {
    if (index === this.cursor) return;
    this.cursor = index;
    if (this.data) this.renderReadout();
  }

  private onPointer(e: PointerEvent): void {
    const g = this.geometry;
    if (!g) return;
    const rect = this.box.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    this.setCursor(nearestIndex(g.xs, x));
  }

  private onKey(e: KeyboardEvent): void {
    const n = this.data?.points.length ?? 0;
    if (n < 2) return;
    const current = this.cursor ?? n - 1;
    const big = Math.max(1, Math.round(n / 20));
    let next: number | null = null;
    if (e.key === "ArrowLeft") next = current - (e.shiftKey ? big : 1);
    else if (e.key === "ArrowRight") next = current + (e.shiftKey ? big : 1);
    else if (e.key === "PageUp") next = current - big;
    else if (e.key === "PageDown") next = current + big;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = n - 1;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    this.setCursor(Math.min(n - 1, Math.max(0, next)));
  }
}
