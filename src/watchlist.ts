// The watchlist: one compact row per symbol, updated in place, with a detail
// panel (day range, alerts, remove) and reordering by drag or keyboard.

import type { Api } from "./api";
import {
  ALERT_KINDS,
  arrow,
  direction,
  formatChange,
  formatNumber,
  formatPrice,
  formatSigned,
  formatTime,
  isPercentAlert,
  marketLabel,
} from "./format";
import { icon } from "./icons";
import { rangeLabel, type PeriodView } from "./periods";
import { formatQuantity, parseAmount, rowFigures } from "./portfolio";
import { createSpark, updateSpark, type SparkView } from "./sparkline";
import type { AlertInput, AlertKind, ChartRange, Holding, Row } from "./types";

/** A period other than 1D: its view once the history is loaded. */
export interface PeriodState {
  range: ChartRange;
  view: PeriodView | null;
  error: string | null;
}

export type DisplayRow = Row & { period?: PeriodState };

interface RowView {
  el: HTMLElement;
  main: HTMLElement;
  sym: HTMLElement;
  bell: HTMLElement;
  badge: HTMLElement;
  delay: HTMLElement;
  name: HTMLElement;
  gain: HTMLElement;
  price: HTMLElement;
  currency: HTMLElement;
  change: HTMLElement;
  spark: SparkView;
  detail: HTMLElement | null;
  lastPrice: number | null;
  texts: Map<HTMLElement, string>;
}

function setText(view: RowView, el: HTMLElement, text: string): void {
  if (view.texts.get(el) === text) return;
  view.texts.set(el, text);
  el.textContent = text;
}

export class Watchlist {
  readonly root: HTMLElement;
  private readonly list: HTMLElement;
  private readonly empty: HTMLElement;
  private views = new Map<string, RowView>();
  private rows: DisplayRow[] = [];
  private expanded: string | null = null;
  private dragSymbol: string | null = null;
  private portfolio = false;
  private readonly emptyWatch: HTMLElement;
  private readonly emptyPortfolio: HTMLElement;

  constructor(
    private readonly api: Api,
    private readonly onLayout: () => void,
    private readonly onError: (message: string) => void,
    private readonly onChart: (symbol: string) => void,
  ) {
    this.root = document.createElement("div");
    this.root.className = "watchlist";
    this.root.innerHTML = `
      <div class="empty" hidden>
        <div class="empty-watch">
          <p class="empty-title">Your watchlist is empty.</p>
          <p>Search above for a company name or a ticker (for example AAPL, SHOP.TO or BTC-USD) and press Enter to add it.</p>
        </div>
        <div class="empty-portfolio" hidden>
          <p class="empty-title">No positions yet.</p>
          <p>Turn off portfolio mode (briefcase button), click a symbol and enter its quantity under Position.</p>
        </div>
      </div>
      <div class="rows" role="list" aria-label="Watchlist"></div>`;
    this.list = this.root.querySelector(".rows")!;
    this.empty = this.root.querySelector(".empty")!;
    this.emptyWatch = this.root.querySelector(".empty-watch")!;
    this.emptyPortfolio = this.root.querySelector(".empty-portfolio")!;
    this.list.addEventListener("keydown", (e) => this.onKey(e));
    this.list.addEventListener("click", (e) => this.onClick(e));
    this.bindDrag();
  }

  get hasExpanded(): boolean {
    return this.expanded !== null;
  }

  collapse(): void {
    if (this.expanded) this.toggle(this.expanded);
  }

  expand(symbol: string): void {
    if (this.expanded !== symbol) this.toggle(symbol);
  }

  tracked(): Set<string> {
    return new Set(this.rows.map((r) => r.item.symbol));
  }

  /** In portfolio mode only the symbols with a position are listed, with their value. */
  render(allRows: DisplayRow[], portfolio = false): void {
    this.portfolio = portfolio;
    const rows = portfolio ? allRows.filter((r) => r.item.holding) : allRows;
    this.rows = rows;
    this.root.classList.toggle("portfolio", portfolio);
    this.empty.hidden = rows.length > 0;
    this.emptyWatch.hidden = portfolio && allRows.length > 0;
    this.emptyPortfolio.hidden = !this.emptyWatch.hidden;
    const seen = new Set<string>();
    let previous: Element | null = null;
    for (const row of rows) {
      const symbol = row.item.symbol;
      seen.add(symbol);
      let view = this.views.get(symbol);
      if (!view) {
        view = this.createRow(symbol);
        this.views.set(symbol, view);
      }
      this.updateRow(view, row);
      // Keep DOM order equal to the watchlist order with minimal moves.
      const expected: Element | null = previous ? previous.nextElementSibling : this.list.firstElementChild;
      if (expected !== view.el) this.list.insertBefore(view.el, expected);
      previous = view.el;
    }
    for (const [symbol, view] of this.views) {
      if (!seen.has(symbol)) {
        view.el.remove();
        this.views.delete(symbol);
        if (this.expanded === symbol) this.expanded = null;
      }
    }
    this.onLayout();
  }

  private createRow(symbol: string): RowView {
    const el = document.createElement("div");
    el.className = "row";
    el.dataset.symbol = symbol;
    el.setAttribute("role", "listitem");
    el.innerHTML = `
      <div class="row-main" tabindex="0" draggable="true" aria-expanded="false">
        <div class="id">
          <div class="line1"><span class="sym"></span><span class="bell" hidden>${icon("bell")}</span><span class="badge" hidden></span><span class="badge delay" hidden>Delayed</span></div>
          <div class="name-line"><span class="name"></span><span class="gain" hidden></span></div>
        </div>
        <div class="spark-cell"></div>
        <div class="px">
          <div class="price"><span class="value"></span> <span class="currency"></span></div>
          <div class="change"></div>
        </div>
      </div>`;
    const spark = createSpark();
    el.querySelector(".spark-cell")!.append(spark.svg);
    const q = <T extends HTMLElement>(s: string) => el.querySelector<T>(s)!;
    return {
      el,
      main: q(".row-main"),
      sym: q(".sym"),
      bell: q(".bell"),
      badge: q(".badge"),
      delay: q(".delay"),
      name: q(".name"),
      gain: q(".gain"),
      price: q(".price .value"),
      currency: q(".currency"),
      change: q(".change"),
      spark,
      detail: null,
      lastPrice: null,
      texts: new Map(),
    };
  }

  private updateRow(view: RowView, row: DisplayRow): void {
    const { item, quote } = row;
    setText(view, view.sym, item.symbol);
    view.bell.hidden = item.alerts.length === 0;
    view.bell.title = `${item.alerts.length} alert${item.alerts.length === 1 ? "" : "s"}`;
    view.el.classList.toggle("stale", row.stale);

    if (!quote) {
      setText(view, view.name, row.error ?? item.name);
      view.name.classList.toggle("error-text", !!row.error);
      view.name.title = row.error ?? item.name;
      setText(view, view.price, row.error ? "n/a" : "Loading...");
      setText(view, view.currency, "");
      setText(view, view.change, "");
      view.badge.hidden = true;
      view.delay.hidden = true;
      view.gain.hidden = true;
      updateSpark(view.spark, [], null);
      return;
    }

    view.name.classList.remove("error-text");
    setText(view, view.name, quote.name);
    view.name.title = quote.name;
    const showBadge = quote.marketState !== "Open";
    view.badge.hidden = !showBadge;
    if (showBadge) setText(view, view.badge, marketLabel(quote.marketState));
    // A delay only matters while the market trades.
    view.delay.hidden = !quote.delayedMinutes || quote.marketState === "Closed";
    view.delay.title = quote.delayedMinutes ? `Quotes delayed by ${quote.delayedMinutes} min` : "";

    setText(view, view.price, formatPrice(quote.price, quote.priceHint));
    setText(view, view.currency, quote.currency);
    view.el.title = row.stale ? `Last update ${formatTime(quote.marketTime)}. The data source is not responding.` : "";
    const sparkCell = view.spark.svg.parentElement!;
    const period = row.period;

    if (!period) {
      const dir = direction(quote.change);
      setText(view, view.change, `${arrow(dir)} ${formatChange(quote)}`);
      view.change.title = "";
      view.el.dataset.dir = dir;
      sparkCell.title =
        quote.dayLow !== null && quote.dayHigh !== null
          ? `${quote.kind === "Crypto" ? "24h" : "Day"} range ${formatPrice(quote.dayLow, quote.priceHint)} to ${formatPrice(quote.dayHigh, quote.priceHint)} ${quote.currency}`
          : "";
      updateSpark(view.spark, quote.points, quote.referencePrice);
    } else if (period.view) {
      const p = period.view;
      const dir = direction(p.change);
      const label = rangeLabel(period.range);
      setText(view, view.change, `${arrow(dir)} ${formatChange({ change: p.change, changePercent: p.changePercent, priceHint: quote.priceHint })}`);
      view.change.title = `Change over ${label}`;
      view.el.dataset.dir = dir;
      sparkCell.title = `${label} range ${formatPrice(p.low, quote.priceHint)} to ${formatPrice(p.high, quote.priceHint)} ${quote.currency}`;
      updateSpark(view.spark, p.points, p.reference, true);
    } else {
      // History not loaded yet, or unavailable for this symbol.
      setText(view, view.change, period.error ? "n/a" : "...");
      view.change.title = period.error ?? "Loading the history";
      view.el.dataset.dir = "flat";
      sparkCell.title = period.error ?? "";
      updateSpark(view.spark, [], null);
    }
    sparkCell.title = sparkCell.title ? `${sparkCell.title}. Click to enlarge.` : "Click to enlarge.";
    this.updatePosition(view, row);

    // Brief tint when the price moves (150 ms, no repeat).
    if (view.lastPrice !== null && quote.price !== view.lastPrice) {
      const cls = quote.price > view.lastPrice ? "tick-up" : "tick-down";
      view.main.classList.add(cls);
      window.setTimeout(() => view.main.classList.remove(cls), 150);
    }
    view.lastPrice = quote.price;

    if (view.detail) this.updateDetailInfo(view.detail, row);
  }

  /**
   * Portfolio mode: the row shows the position's value and its change over the
   * period instead of the price, and "quantity x price" with the total gain
   * instead of the name.
   */
  private updatePosition(view: RowView, row: DisplayRow): void {
    const quote = row.quote!;
    const f = this.portfolio ? rowFigures(row) : null;
    if (!f) {
      view.gain.hidden = true;
      return;
    }
    const holding = row.item.holding!;
    setText(view, view.name, `${formatQuantity(holding.quantity)} x ${formatPrice(quote.price, quote.priceHint)}`);
    view.name.title = `${quote.name}: ${formatQuantity(holding.quantity)} units at ${formatPrice(quote.price, quote.priceHint)} ${quote.currency}`;
    setText(view, view.price, formatNumber(f.value, 2));
    const label = row.period ? rangeLabel(row.period.range) : "1D";
    if (f.change !== null && f.changePercent !== null) {
      const dir = direction(f.change);
      setText(view, view.change, `${arrow(dir)} ${formatSigned(f.change, 2)} (${formatSigned(f.changePercent, 2)}%)`);
      view.change.title = `Value change over ${label}`;
      view.el.dataset.dir = dir;
    }
    view.gain.hidden = f.gain === null;
    if (f.gain !== null && f.gainPercent !== null) {
      setText(view, view.gain, `${formatSigned(f.gainPercent, 1)}%`);
      view.gain.dataset.dir = direction(f.gain);
      view.gain.title = `Total gain ${formatSigned(f.gain, 2)} ${quote.currency} against an average cost of ${formatPrice(holding.unitCost!, quote.priceHint)}`;
    }
  }

  // Detail panel ---------------------------------------------------------

  private toggle(symbol: string): void {
    const opening = this.expanded !== symbol;
    if (this.expanded) {
      const old = this.views.get(this.expanded);
      old?.detail?.remove();
      if (old) {
        old.detail = null;
        old.main.setAttribute("aria-expanded", "false");
        old.el.classList.remove("open");
      }
      this.expanded = null;
    }
    if (opening) {
      const view = this.views.get(symbol);
      const row = this.rows.find((r) => r.item.symbol === symbol);
      if (view && row) {
        view.detail = this.buildDetail(row);
        view.el.append(view.detail);
        view.main.setAttribute("aria-expanded", "true");
        view.el.classList.add("open");
        this.expanded = symbol;
      }
    }
    this.onLayout();
  }

  private buildDetail(row: Row): HTMLElement {
    const d = document.createElement("div");
    d.className = "detail";
    d.innerHTML = `
      <dl class="facts"></dl>
      <div class="position">
        <div class="alerts-head"><span class="label">Position</span></div>
        <div class="position-fields">
          <label class="pos-field"><span>Quantity</span><input type="text" inputmode="decimal" class="pos-qty" placeholder="0" /></label>
          <label class="pos-field"><span>Average cost <span class="pos-currency"></span></span><input type="text" inputmode="decimal" class="pos-cost" placeholder="Optional" /></label>
        </div>
        <div class="alert-actions">
          <button type="button" class="button primary save-position" hidden>Save position</button>
          <button type="button" class="button clear-position" hidden>Clear position</button>
          <span class="position-message" role="status"></span>
        </div>
      </div>
      <div class="alerts">
        <div class="alerts-head"><span class="label">Alerts</span></div>
        <div class="alert-rules"></div>
        <div class="alert-actions">
          <button type="button" class="button add-alert">${icon("plus")}<span>Add alert</span></button>
          <button type="button" class="button primary save-alerts" hidden>Save alerts</button>
          <span class="alert-message" role="status"></span>
        </div>
      </div>
      <div class="detail-actions">
        <button type="button" class="button open-chart">Open chart</button>
        <button type="button" class="button danger remove">Remove ${row.item.symbol}</button>
      </div>`;
    this.bindPosition(d, row);
    const rules = d.querySelector<HTMLElement>(".alert-rules")!;
    const save = d.querySelector<HTMLButtonElement>(".save-alerts")!;
    const message = d.querySelector<HTMLElement>(".alert-message")!;
    const dirty = () => {
      save.hidden = false;
      message.textContent = "";
    };
    for (const rule of row.item.alerts) rules.append(this.alertRow(rule.kind, String(rule.value), rule.id, dirty));
    if (!row.item.alerts.length) rules.append(this.noAlerts());

    d.querySelector(".add-alert")!.addEventListener("click", () => {
      rules.querySelector(".no-alerts")?.remove();
      const suggested = row.quote ? formatPrice(row.quote.price, row.quote.priceHint).replace(/,/g, "") : "";
      const r = this.alertRow("PriceAbove", suggested, null, dirty);
      rules.append(r);
      r.querySelector("input")!.focus();
      dirty();
      this.onLayout();
    });
    save.addEventListener("click", () => void this.saveAlerts(row.item.symbol, rules, save, message));
    d.querySelector(".open-chart")!.addEventListener("click", () => this.onChart(row.item.symbol));
    d.querySelector(".remove")!.addEventListener("click", () => void this.remove(row.item.symbol));
    this.updateDetailInfo(d, row);
    return d;
  }

  private bindPosition(d: HTMLElement, row: Row): void {
    const symbol = row.item.symbol;
    const qty = d.querySelector<HTMLInputElement>(".pos-qty")!;
    const cost = d.querySelector<HTMLInputElement>(".pos-cost")!;
    const save = d.querySelector<HTMLButtonElement>(".save-position")!;
    const clear = d.querySelector<HTMLButtonElement>(".clear-position")!;
    const message = d.querySelector<HTMLElement>(".position-message")!;
    d.querySelector(".pos-currency")!.textContent = row.quote ? `(${row.quote.currency})` : "";
    const holding = row.item.holding;
    if (holding) {
      qty.value = String(holding.quantity);
      cost.value = holding.unitCost === null ? "" : String(holding.unitCost);
    }
    clear.hidden = !holding;
    const say = (text: string, error = false) => {
      message.textContent = text;
      message.classList.toggle("error-text", error);
    };
    const dirty = () => {
      save.hidden = false;
      say("");
    };
    qty.addEventListener("input", dirty);
    cost.addEventListener("input", dirty);
    const submit = async () => {
      const quantity = parseAmount(qty.value);
      const unitCost = parseAmount(cost.value);
      if (quantity === null || Number.isNaN(quantity) || quantity <= 0) {
        say("Enter a quantity greater than zero, for example 12 or 0.5.", true);
        qty.focus();
        return;
      }
      if (Number.isNaN(unitCost) || (unitCost !== null && unitCost < 0)) {
        say("Enter an average cost of zero or more, or leave it empty.", true);
        cost.focus();
        return;
      }
      const next: Holding = { quantity, unitCost };
      try {
        await this.api.setHolding(symbol, next);
        save.hidden = true;
        clear.hidden = false;
        say("Position saved.");
      } catch (err) {
        say(String(err), true);
      }
    };
    save.addEventListener("click", () => void submit());
    for (const input of [qty, cost]) {
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void submit();
        }
      });
    }
    clear.addEventListener("click", async () => {
      try {
        await this.api.setHolding(symbol, null);
        qty.value = "";
        cost.value = "";
        save.hidden = true;
        clear.hidden = true;
        say("Position cleared.");
      } catch (err) {
        say(String(err), true);
      }
    });
  }

  private noAlerts(): HTMLElement {
    const p = document.createElement("p");
    p.className = "no-alerts muted";
    p.textContent = "No alerts. Add one to get a Windows notification when a price is reached.";
    return p;
  }

  private alertRow(kind: AlertKind, value: string, id: number | null, dirty: () => void): HTMLElement {
    const r = document.createElement("div");
    r.className = "alert-rule";
    if (id !== null) r.dataset.id = String(id);
    const options = ALERT_KINDS.map(
      (k) => `<option value="${k.kind}"${k.kind === kind ? " selected" : ""}>${k.label}</option>`,
    ).join("");
    r.innerHTML = `
      <select aria-label="Alert condition">${options}</select>
      <input type="text" inputmode="decimal" aria-label="Alert value" />
      <span class="unit"></span>
      <button type="button" class="icon-button" title="Delete alert" aria-label="Delete alert">${icon("close")}</button>`;
    const select = r.querySelector("select")!;
    const input = r.querySelector("input")!;
    const unit = r.querySelector<HTMLElement>(".unit")!;
    input.value = value;
    const syncUnit = () => (unit.textContent = isPercentAlert(select.value as AlertKind) ? "%" : "");
    syncUnit();
    select.addEventListener("change", () => {
      syncUnit();
      dirty();
    });
    input.addEventListener("input", dirty);
    r.querySelector("button")!.addEventListener("click", () => {
      r.remove();
      dirty();
      this.onLayout();
    });
    return r;
  }

  private async saveAlerts(symbol: string, rules: HTMLElement, save: HTMLButtonElement, message: HTMLElement) {
    const inputs: AlertInput[] = [];
    for (const r of rules.querySelectorAll<HTMLElement>(".alert-rule")) {
      const raw = r.querySelector("input")!.value.trim().replace(/,/g, "").replace(/%$/, "");
      const value = Number(raw);
      if (raw === "" || !Number.isFinite(value)) {
        message.textContent = "Enter a number for each alert, for example 150.25 or -3.";
        message.classList.add("error-text");
        r.querySelector("input")!.focus();
        return;
      }
      inputs.push({ id: r.dataset.id ? Number(r.dataset.id) : null, kind: r.querySelector("select")!.value as AlertKind, value });
    }
    try {
      await this.api.setAlerts(symbol, inputs);
      save.hidden = true;
      message.classList.remove("error-text");
      message.textContent = inputs.length ? "Alerts saved." : "Alerts removed.";
      if (!inputs.length) rules.append(this.noAlerts());
      // New rules get their ids from the backend.
      await this.reloadRuleIds(symbol);
    } catch (err) {
      message.classList.add("error-text");
      message.textContent = String(err);
    }
  }

  private async reloadRuleIds(symbol: string): Promise<void> {
    const snap = await this.api.getSnapshot();
    const item = snap.settings.watchlist.find((i) => i.symbol === symbol);
    const rules = this.views.get(symbol)?.detail?.querySelectorAll<HTMLElement>(".alert-rule");
    if (!item || !rules) return;
    rules.forEach((r, i) => {
      const id = item.alerts[i]?.id;
      if (id !== undefined) r.dataset.id = String(id);
    });
  }

  private updateDetailInfo(d: HTMLElement, row: DisplayRow): void {
    const facts = d.querySelector<HTMLElement>(".facts")!;
    const q = row.quote;
    const entries: [string, string][] = [];
    if (q) {
      const crypto = q.kind === "Crypto";
      if (q.dayLow !== null && q.dayHigh !== null) {
        entries.push([crypto ? "24h range" : "Day range", `${formatPrice(q.dayLow, q.priceHint)} to ${formatPrice(q.dayHigh, q.priceHint)}`]);
      }
      entries.push([crypto ? "Price 24h ago" : "Previous close", formatPrice(q.referencePrice, q.priceHint)]);
      const p = row.period?.view;
      if (row.period && p) {
        const label = rangeLabel(row.period.range);
        entries.push([`${label} range`, `${formatPrice(p.low, q.priceHint)} to ${formatPrice(p.high, q.priceHint)}`]);
        entries.push([`${label} start`, formatPrice(p.reference, q.priceHint)]);
      }
      entries.push(["Market", `${q.exchange}, ${marketLabel(q.marketState)}${q.delayedMinutes ? `, delayed ${q.delayedMinutes} min` : ""}`]);
      entries.push(["Last trade", formatTime(q.marketTime)]);
      // The position, whatever the mode, once one is saved.
      const f = rowFigures(row);
      if (f) {
        entries.push(["Market value", `${formatNumber(f.value, 2)} ${q.currency}`]);
        if (f.cost !== null && f.gain !== null && f.gainPercent !== null) {
          entries.push(["Cost basis", `${formatNumber(f.cost, 2)} ${q.currency}`]);
          entries.push(["Total gain", `${formatSigned(f.gain, 2)} (${formatSigned(f.gainPercent, 2)}%)`]);
        }
      }
    } else {
      entries.push(["Status", row.error ?? "Waiting for the first update"]);
    }
    const html = entries.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
    if (facts.innerHTML !== html) facts.innerHTML = html;
  }

  private async remove(symbol: string): Promise<void> {
    try {
      const index = this.rows.findIndex((r) => r.item.symbol === symbol);
      await this.api.removeSymbol(symbol);
      // Keep keyboard focus in the list.
      const next = this.rows[index + 1] ?? this.rows[index - 1];
      if (next) window.setTimeout(() => this.views.get(next.item.symbol)?.main.focus(), 0);
    } catch (err) {
      this.onError(String(err));
    }
  }

  // Interaction ------------------------------------------------------------

  private rowOf(target: EventTarget | null): string | null {
    const main = (target as HTMLElement | null)?.closest?.<HTMLElement>(".row-main");
    return main?.parentElement?.dataset.symbol ?? null;
  }

  private onClick(e: MouseEvent): void {
    const symbol = this.rowOf(e.target);
    // The small chart opens the large one instead of the detail panel.
    if (symbol && (e.target as HTMLElement).closest(".spark-cell")) {
      this.onChart(symbol);
      return;
    }
    if (symbol) this.toggle(symbol);
  }

  private onKey(e: KeyboardEvent): void {
    const symbol = this.rowOf(e.target);
    if (!symbol || (e.target as HTMLElement).classList.contains("row-main") === false) return;
    const index = this.rows.findIndex((r) => r.item.symbol === symbol);
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const to = index + (e.key === "ArrowUp" ? -1 : 1);
      if (to >= 0 && to < this.rows.length) {
        void this.api.moveSymbol(symbol, to).then(() => {
          window.setTimeout(() => this.views.get(symbol)?.main.focus(), 0);
        });
      }
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const next = this.rows[index + (e.key === "ArrowUp" ? -1 : 1)];
      if (next) this.views.get(next.item.symbol)?.main.focus();
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      this.toggle(symbol);
    } else if (e.key === "Delete") {
      e.preventDefault();
      void this.remove(symbol);
    }
  }

  private bindDrag(): void {
    this.list.addEventListener("dragstart", (e) => {
      this.dragSymbol = this.rowOf(e.target);
      if (!this.dragSymbol || !e.dataTransfer) return;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", this.dragSymbol);
      this.views.get(this.dragSymbol)?.el.classList.add("dragging");
    });
    this.list.addEventListener("dragover", (e) => {
      if (!this.dragSymbol) return;
      e.preventDefault();
      const target = (e.target as HTMLElement).closest<HTMLElement>(".row");
      this.list.querySelectorAll(".drop-before, .drop-after").forEach((el) => el.classList.remove("drop-before", "drop-after"));
      if (target && target.dataset.symbol !== this.dragSymbol) {
        const rect = target.getBoundingClientRect();
        target.classList.add(e.clientY < rect.top + rect.height / 2 ? "drop-before" : "drop-after");
      }
    });
    this.list.addEventListener("drop", (e) => {
      e.preventDefault();
      const target = this.list.querySelector<HTMLElement>(".drop-before, .drop-after");
      const symbol = this.dragSymbol;
      if (target && symbol) {
        const order = this.rows.map((r) => r.item.symbol).filter((s) => s !== symbol);
        let to = order.indexOf(target.dataset.symbol!);
        if (target.classList.contains("drop-after")) to += 1;
        void this.api.moveSymbol(symbol, to);
      }
      this.endDrag();
    });
    this.list.addEventListener("dragend", () => this.endDrag());
  }

  private endDrag(): void {
    this.list.querySelectorAll(".drop-before, .drop-after, .dragging").forEach((el) =>
      el.classList.remove("drop-before", "drop-after", "dragging"),
    );
    this.dragSymbol = null;
  }
}
