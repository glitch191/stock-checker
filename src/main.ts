import "@fontsource-variable/jetbrains-mono";
import "./styles.css";
import { createApi, isTauri, type Api } from "./api";
import { ChartView, type ChartData } from "./chartView";
import { DiagnosticsPanel } from "./diagnostics";
import { arrow, formatNumber, formatSigned, formatTime } from "./format";
import { icon } from "./icons";
import { HistoryStore, periodView, rangeLabel, RANGES } from "./periods";
import { totalsByCurrency } from "./portfolio";
import { SearchBox } from "./search";
import { SettingsPanel } from "./settingsPanel";
import type { ChartRange, Snapshot, Theme } from "./types";
import { Watchlist, type DisplayRow } from "./watchlist";
import { applyZoom, clampZoom, DEFAULT_ZOOM, stepZoom, windowWidth } from "./zoom";

class App {
  private snapshot: Snapshot | null = null;
  private zoom = DEFAULT_ZOOM;
  private view: "list" | "settings" | "chart" = "list";
  private fitQueued = false;
  private range: ChartRange = "Day";
  private portfolio = false;
  private readonly histories: HistoryStore;

  private readonly app = document.getElementById("app")!;
  private readonly status: HTMLElement;
  private readonly pinButton: HTMLButtonElement;
  private readonly banners: HTMLElement;
  private readonly periods: HTMLElement;
  private readonly scroll: HTMLElement;
  private readonly inner: HTMLElement;
  private readonly search: SearchBox;
  private readonly watchlist: Watchlist;
  private readonly settings: SettingsPanel;
  private readonly chart: ChartView;
  private readonly diagnostics: DiagnosticsPanel;

  constructor(private readonly api: Api) {
    const layout = () => this.scheduleFit();
    this.app.innerHTML = `
      <header class="bar">
        <div class="title">
          <h1>Stock Checker</h1>
          <span class="status" role="status"></span>
        </div>
        <div class="actions">
          <button type="button" class="icon-button" data-action="portfolio" title="Portfolio mode" aria-label="Portfolio mode" aria-pressed="false">${icon("briefcase")}</button>
          <button type="button" class="icon-button" data-action="refresh" title="Refresh now" aria-label="Refresh now">${icon("refresh")}</button>
          <button type="button" class="icon-button" data-action="pin" title="Pin window" aria-label="Pin window" aria-pressed="false">${icon("pin")}</button>
          <button type="button" class="icon-button" data-action="settings" title="Settings" aria-label="Settings">${icon("sliders")}</button>
        </div>
      </header>
      <div class="breadth" hidden></div>
      <div class="periods" role="group" aria-label="Chart period" hidden></div>
      <div class="banners"></div>
      <div class="scroll"><div class="scroll-inner"></div></div>`;
    this.status = this.app.querySelector(".status")!;
    this.pinButton = this.app.querySelector('[data-action="pin"]')!;
    this.banners = this.app.querySelector(".banners")!;
    this.periods = this.app.querySelector(".periods")!;
    for (const r of RANGES) {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.range = r.id;
      b.title = r.title;
      b.textContent = r.label;
      b.setAttribute("aria-pressed", "false");
      this.periods.append(b);
    }
    this.histories = new HistoryStore(api, () => this.renderRows());
    this.periods.addEventListener("click", (e) => {
      const range = (e.target as HTMLElement).closest<HTMLElement>("[data-range]")?.dataset.range;
      if (range) this.setRange(range as ChartRange);
    });
    this.scroll = this.app.querySelector(".scroll")!;
    this.inner = this.app.querySelector(".scroll-inner")!;

    this.watchlist = new Watchlist(
      api,
      layout,
      (msg) => this.showError(msg),
      (symbol) => this.openChart(symbol),
    );
    this.chart = new ChartView(() => this.showView("list"));
    this.search = new SearchBox(api, () => this.watchlist.tracked(), layout);
    this.settings = new SettingsPanel(
      api,
      () => this.showView("list"),
      (z) => this.setZoom(z),
      (p) => void api.updateSettings({ pinned: p }),
      (t) => this.setTheme(t),
    );
    this.diagnostics = new DiagnosticsPanel(api, layout);
    this.banners.after(this.search.root);
    this.inner.append(this.watchlist.root);
    this.app.append(this.diagnostics.root);

    this.app.querySelector(".actions")!.addEventListener("click", (e) => {
      const action = (e.target as HTMLElement).closest<HTMLElement>("[data-action]")?.dataset.action;
      if (action === "portfolio") this.setPortfolio(!this.portfolio);
      if (action === "refresh") void api.refreshNow();
      if (action === "pin") void api.updateSettings({ pinned: this.pinButton.getAttribute("aria-pressed") !== "true" });
      if (action === "settings") this.showView(this.view === "settings" ? "list" : "settings");
    });

    new ResizeObserver(layout).observe(this.inner);
    document.addEventListener("keydown", (e) => this.onKey(e));
    window.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        this.setZoom(stepZoom(this.zoom, e.deltaY < 0 ? 1 : -1));
      },
      { passive: false },
    );

    api.on<Snapshot>("snapshot", (s) => this.render(s));
    api.on("window-shown", () => void this.reload());
    api.on("window-hidden", () => this.goHome());
    api.on("open-settings", () => this.showView("settings"));
    api.on<boolean>("pinned-changed", (p) => this.setPinned(p));
    api.on<boolean>("autostart-changed", (v) => this.settings.setAutostart(v));
  }

  async start(): Promise<void> {
    const snap = await this.api.getSnapshot();
    this.zoom = clampZoom(snap.settings.zoom);
    applyZoom(this.zoom);
    applyTheme(snap.settings.theme);
    this.range = snap.settings.chartRange ?? "Day";
    this.portfolio = snap.settings.portfolioMode ?? false;
    this.render(snap);
    const params = new URLSearchParams(location.search);
    if (!isTauri()) this.applyPreviewParams(params);
    // Size the window before it is first shown, so nothing jumps.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await this.fit();
    await this.api.frontendReady();
  }

  private async reload(): Promise<void> {
    this.render(await this.api.getSnapshot());
  }

  private render(snap: Snapshot): void {
    this.snapshot = snap;
    this.setPinned(snap.settings.pinned);
    this.renderStatus(snap);
    this.renderBanners(snap);
    this.renderRows();
    this.search.refreshTracked();
    if (this.view === "settings") this.settings.update(snap.settings);
  }

  private renderStatus(snap: Snapshot): void {
    let text = "";
    if (snap.rows.length === 0) text = "";
    else if (snap.lastUpdate === null) text = "Waiting for data";
    else if (snap.stale) text = `Not updated since ${formatTime(snap.lastUpdate)}`;
    else text = `Updated ${formatTime(snap.lastUpdate)}`;
    if (this.status.textContent !== text) {
      this.status.textContent = text;
      this.status.title = text;
    }
    this.status.classList.toggle("warn", snap.stale);
  }

  /** Rows with the change and chart of the selected period. */
  private displayRows(snap: Snapshot): DisplayRow[] {
    const range = this.range;
    if (range === "Day") return snap.rows;
    return snap.rows.map((row) => {
      if (!row.quote) return row;
      const entry = this.histories.get(row.item.symbol, range);
      const view = entry?.history ? periodView(row.quote, entry.history) : null;
      return { ...row, period: { range, view, error: view ? null : (entry?.error ?? null) } };
    });
  }

  private renderRows(): void {
    const snap = this.snapshot;
    if (!snap) return;
    const rows = this.displayRows(snap);
    this.periods.hidden = snap.rows.length === 0;
    this.periods.querySelectorAll<HTMLElement>("[data-range]").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.range === this.range));
    });
    const portfolioButton = this.app.querySelector<HTMLElement>('[data-action="portfolio"]')!;
    portfolioButton.setAttribute("aria-pressed", String(this.portfolio));
    portfolioButton.title = this.portfolio ? "Portfolio mode: on (show the whole watchlist)" : "Portfolio mode: show positions, values and gains";
    if (this.portfolio) this.renderTotals(rows);
    else this.renderBreadth(rows);
    this.watchlist.render(rows, this.portfolio);
    if (this.view === "chart") this.renderChart();
  }

  /** Closing the window forgets where the user was: next time opens on the watchlist. */
  private goHome(): void {
    if (this.view !== "list") this.showView("list");
    this.search.reset();
    this.watchlist.collapse();
    if (this.diagnostics.open) this.diagnostics.toggle();
    this.scroll.scrollTop = 0;
  }

  private openChart(symbol: string): void {
    const row = this.snapshot?.rows.find((r) => r.item.symbol === symbol);
    if (!row?.quote) return;
    this.chart.open(symbol);
    this.showView("chart");
  }

  /** Feeds the large chart: today's points for 1D, a daily history otherwise. */
  private renderChart(): void {
    const row = this.snapshot?.rows.find((r) => r.item.symbol === this.chart.symbol);
    if (!row?.quote) {
      this.showView("list");
      return;
    }
    const quote = row.quote;
    const range = this.range;
    let data: ChartData;
    if (range === "Day") {
      data = { quote, range, points: quote.points, reference: quote.referencePrice, evenly: false, error: null };
    } else {
      const entry = this.histories.get(quote.symbol, range, true);
      const view = entry?.history ? periodView(quote, entry.history) : null;
      data = {
        quote,
        range,
        points: view?.points ?? [],
        reference: view?.reference ?? quote.price,
        // Trading-day scale: nights and weekends take no room, and days with
        // hourly points are as wide as days with a single daily point.
        evenly: true,
        error: view ? null : (entry?.error ?? null),
      };
    }
    this.chart.update(data);
    this.scheduleFit();
  }

  private setRange(range: ChartRange): void {
    if (range === this.range) return;
    this.range = range;
    this.histories.focus(range);
    if (this.snapshot) this.snapshot.settings.chartRange = range;
    void this.api.updateSettings({ chartRange: range });
    this.renderRows();
  }

  private setPortfolio(on: boolean): void {
    this.portfolio = on;
    if (this.snapshot) this.snapshot.settings.portfolioMode = on;
    void this.api.updateSettings({ portfolioMode: on });
    this.watchlist.collapse();
    this.renderRows();
  }

  /** Portfolio totals, one line per currency: value, change over the period, total gain. */
  private renderTotals(rows: DisplayRow[]): void {
    const el = this.app.querySelector<HTMLElement>(".breadth")!;
    const totals = totalsByCurrency(rows);
    el.hidden = totals.length === 0;
    el.classList.add("totals");
    if (el.hidden) return;
    const label = rangeLabel(this.range);
    const dirOf = (v: number) => (v > 0 ? "up" : v < 0 ? "down" : "");
    const html = totals
      .map((t) => {
        const change =
          t.change === null || t.changePercent === null
            ? `<span class="chg" title="Loading the history">${label} ...</span>`
            : `<span class="chg ${dirOf(t.change)}" title="Value change over ${label}">${label} ${formatSigned(t.change, 2)} (${formatSigned(t.changePercent, 2)}%)</span>`;
        const note = t.withoutCost ? `, ${t.withoutCost} position${t.withoutCost === 1 ? "" : "s"} without an average cost left out` : "";
        const gain =
          t.gain === null || t.gainPercent === null
            ? ""
            : `<span class="gain-total ${dirOf(t.gain)}" title="Total gain against the average costs${note}">Gain ${formatSigned(t.gain, 2)} (${formatSigned(t.gainPercent, 1)}%)</span>`;
        return `<div class="total-line"><span class="value"><b>${formatNumber(t.value, 2)}</b> ${t.currency}</span><span class="figs">${change}${gain}</span></div>`;
      })
      .join("");
    if (el.innerHTML !== html) el.innerHTML = html;
  }

  /** Market breadth over the selected period: symbols up and down, and the average change. */
  private renderBreadth(rows: DisplayRow[]): void {
    const el = this.app.querySelector<HTMLElement>(".breadth")!;
    el.classList.remove("totals");
    const changes = rows.flatMap((r) => {
      if (!r.quote || r.stale) return [];
      if (!r.period) return [r.quote.changePercent];
      return r.period.view ? [r.period.view.changePercent] : [];
    });
    el.hidden = changes.length === 0;
    if (el.hidden) return;
    const up = changes.filter((c) => c > 0).length;
    const down = changes.filter((c) => c < 0).length;
    const avg = changes.reduce((a, b) => a + b, 0) / changes.length;
    const cls = avg > 0 ? "up" : avg < 0 ? "down" : "";
    const html =
      `<span class="up">${arrow("up")} ${up} up</span>` +
      `<span class="down">${arrow("down")} ${down} down</span>` +
      `<span class="avg ${cls}">Avg ${formatSigned(avg, 2)}%</span>`;
    if (el.innerHTML !== html) el.innerHTML = html;
  }

  private renderBanners(snap: Snapshot): void {
    const items: { text: string; kind: string; dismiss?: boolean }[] = [];
    if (snap.demo) items.push({ text: "Demo data: fictional companies and prices.", kind: "info" });
    if (snap.error) items.push({ text: snap.error, kind: "error" });
    if (snap.settingsWarning) items.push({ text: snap.settingsWarning, kind: "warn", dismiss: true });
    const html = items
      .map(
        (b) =>
          `<div class="banner ${b.kind}"><span></span>${
            b.dismiss ? `<button type="button" class="link dismiss">Dismiss</button>` : ""
          }</div>`,
      )
      .join("");
    const key = JSON.stringify(items);
    if (this.banners.dataset.key === key) return;
    this.banners.dataset.key = key;
    this.banners.innerHTML = html;
    this.banners.querySelectorAll<HTMLElement>(".banner span").forEach((el, i) => (el.textContent = items[i].text));
    this.banners.querySelector(".dismiss")?.addEventListener("click", async () => {
      await this.api.dismissWarning();
      void this.reload();
    });
    this.scheduleFit();
  }

  private showError(message: string): void {
    const div = document.createElement("div");
    div.className = "banner error transient";
    div.textContent = message;
    this.banners.append(div);
    window.setTimeout(() => {
      div.remove();
      this.scheduleFit();
    }, 4000);
    this.scheduleFit();
  }

  private showView(view: "list" | "settings" | "chart"): void {
    this.view = view;
    if (view === "chart") {
      this.search.root.hidden = true;
      this.inner.replaceChildren(this.chart.root);
      this.renderChart();
      this.chart.focus();
    } else if (view === "settings") {
      this.search.root.hidden = true;
      this.inner.replaceChildren(this.settings.root);
      if (this.snapshot) void this.settings.open(this.snapshot.settings);
      this.settings.focus();
    } else {
      this.search.root.hidden = false;
      this.inner.replaceChildren(this.watchlist.root);
    }
    this.app.querySelector('[data-action="settings"]')!.setAttribute("aria-pressed", String(view === "settings"));
    this.scheduleFit();
  }

  private setPinned(pinned: boolean): void {
    this.pinButton.setAttribute("aria-pressed", String(pinned));
    this.pinButton.title = pinned ? "Unpin window" : "Pin window";
    this.pinButton.setAttribute("aria-label", this.pinButton.title);
    this.settings.setPinned(pinned);
    if (this.snapshot) this.snapshot.settings.pinned = pinned;
  }

  private setTheme(theme: Theme): void {
    applyTheme(theme);
    if (this.snapshot) this.snapshot.settings.theme = theme;
    void this.api.updateSettings({ theme });
  }

  private setZoom(z: number): void {
    this.zoom = clampZoom(z);
    applyZoom(this.zoom);
    this.settings.setZoom(this.zoom);
    void this.api.updateSettings({ zoom: this.zoom });
    this.scheduleFit();
  }

  private onKey(e: KeyboardEvent): void {
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "d") {
      e.preventDefault();
      this.diagnostics.toggle();
      return;
    }
    if (e.ctrlKey && !e.shiftKey && (e.key === "+" || e.key === "=")) {
      e.preventDefault();
      this.setZoom(stepZoom(this.zoom, 1));
      return;
    }
    if (e.ctrlKey && e.key === "-") {
      e.preventDefault();
      this.setZoom(stepZoom(this.zoom, -1));
      return;
    }
    if (e.ctrlKey && e.key === "0") {
      e.preventDefault();
      this.setZoom(DEFAULT_ZOOM);
      return;
    }
    if ((e.ctrlKey && e.key.toLowerCase() === "f") || (e.key === "/" && !typing)) {
      e.preventDefault();
      if (this.view !== "list") this.showView("list");
      this.search.focus();
      return;
    }
    if (this.search.handleKey(e)) {
      e.preventDefault();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (this.view !== "list") this.showView("list");
      else if (this.search.isActive) this.search.reset();
      else if (this.watchlist.hasExpanded) this.watchlist.collapse();
      else if (!this.snapshot?.settings.pinned) void this.api.hideWindow();
    }
  }

  // Window sizing ----------------------------------------------------------

  private scheduleFit(): void {
    if (this.fitQueued) return;
    this.fitQueued = true;
    requestAnimationFrame(() => {
      this.fitQueued = false;
      void this.fit();
    });
  }

  /** Natural content height: fixed parts plus the full scroll content. */
  private naturalHeight(): number {
    let height = 0;
    for (const child of Array.from(this.app.children) as HTMLElement[]) {
      if (child.hidden) continue;
      height += child === this.scroll ? this.inner.getBoundingClientRect().height : child.getBoundingClientRect().height;
    }
    const style = getComputedStyle(this.app);
    height += parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    return Math.ceil(height);
  }

  private async fit(): Promise<void> {
    const width = windowWidth(this.zoom);
    const applied = await this.api.fitWindow(width, this.naturalHeight());
    if (!isTauri()) {
      document.body.style.setProperty("--frame-w", `${width}px`);
      document.body.style.setProperty("--frame-h", `${Math.min(applied, Math.floor(window.innerHeight * 0.7))}px`);
    }
  }

  private applyPreviewParams(params: URLSearchParams): void {
    document.body.classList.add("browser-preview");
    const query = params.get("search");
    if (query) {
      this.search.input.value = query;
      this.search.input.dispatchEvent(new Event("input"));
    }
    const expand = params.get("expand");
    if (expand) this.watchlist.expand(expand);
    if (params.get("settings") === "1") this.showView("settings");
    const chart = params.get("chart");
    if (chart) this.openChart(chart);
    if (params.get("diag") === "1") this.diagnostics.toggle();
  }
}

/** Dark is the default; the light theme is opt-in from Settings. */
function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme === "Light" ? "light" : "dark";
}

void createApi().then((api) => new App(api).start());
