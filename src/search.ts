// Built-in search by company name or ticker, with suggestions and keyboard
// navigation. Stale responses are ignored so results always match the input.

import type { Api } from "./api";
import { kindLabel } from "./format";
import { icon } from "./icons";
import type { SearchResult } from "./types";

const DEBOUNCE_MS = 250;
const MIN_CHARS = 2;

export class SearchBox {
  readonly root: HTMLElement;
  readonly input: HTMLInputElement;
  private readonly list: HTMLUListElement;
  private readonly status: HTMLElement;
  private results: SearchResult[] = [];
  private active = -1;
  private seq = 0;
  private timer: number | undefined;

  constructor(
    private readonly api: Api,
    private readonly tracked: () => Set<string>,
    private readonly onLayout: () => void,
  ) {
    this.root = document.createElement("div");
    this.root.className = "search";
    this.root.innerHTML = `
      <label class="search-field">
        ${icon("search")}
        <input type="text" spellcheck="false" autocomplete="off" placeholder="Search a company or ticker"
          aria-label="Search a company or ticker" role="combobox" aria-autocomplete="list"
          aria-expanded="false" aria-controls="search-results" />
        <button type="button" class="icon-button clear" title="Clear search" aria-label="Clear search" hidden>${icon("close")}</button>
      </label>
      <div class="search-status" role="status" aria-live="polite" hidden></div>
      <ul id="search-results" class="results" role="listbox" aria-label="Search results" hidden></ul>`;
    this.input = this.root.querySelector("input")!;
    this.list = this.root.querySelector("ul")!;
    this.status = this.root.querySelector(".search-status")!;
    const clear = this.root.querySelector<HTMLButtonElement>(".clear")!;

    this.input.addEventListener("input", () => {
      clear.hidden = this.input.value === "";
      this.schedule();
    });
    clear.addEventListener("click", () => {
      this.reset();
      this.input.focus();
    });
    this.list.addEventListener("mousedown", (e) => e.preventDefault());
    this.list.addEventListener("click", (e) => {
      const li = (e.target as HTMLElement).closest<HTMLLIElement>("li[data-index]");
      if (li) void this.add(Number(li.dataset.index));
    });
  }

  /** True when the search shows something that Escape should clear first. */
  get isActive(): boolean {
    return this.input.value !== "" || !this.list.hidden || !this.status.hidden;
  }

  focus(): void {
    this.input.focus();
    this.input.select();
  }

  reset(): void {
    this.seq++;
    window.clearTimeout(this.timer);
    this.input.value = "";
    this.root.querySelector<HTMLButtonElement>(".clear")!.hidden = true;
    this.results = [];
    this.renderResults();
    this.setStatus(null);
  }

  /** Handles a key pressed in the input; returns true when consumed. */
  handleKey(e: KeyboardEvent): boolean {
    if (e.target !== this.input) return false;
    switch (e.key) {
      case "ArrowDown":
        this.move(1);
        return true;
      case "ArrowUp":
        this.move(-1);
        return true;
      case "Enter":
        if (this.results.length > 0) void this.add(this.active >= 0 ? this.active : 0);
        else if (this.input.value.trim().length >= MIN_CHARS) this.run(this.input.value.trim());
        return true;
      case "Escape":
        if (this.isActive) {
          this.reset();
          return true;
        }
        return false;
      default:
        return false;
    }
  }

  /** Marks results already in the watchlist after the list changed. */
  refreshTracked(): void {
    if (this.results.length) this.renderResults();
  }

  private schedule(): void {
    window.clearTimeout(this.timer);
    const query = this.input.value.trim();
    if (query.length < MIN_CHARS) {
      this.seq++;
      this.results = [];
      this.renderResults();
      this.setStatus(null);
      return;
    }
    this.timer = window.setTimeout(() => this.run(query), DEBOUNCE_MS);
  }

  private async run(query: string): Promise<void> {
    const id = ++this.seq;
    this.setStatus("Searching...");
    try {
      const results = await this.api.search(query);
      if (id !== this.seq) return;
      this.results = results;
      this.active = results.length ? 0 : -1;
      this.renderResults();
      this.setStatus(
        results.length ? null : `No match for "${query}". Try a company name or a ticker like AAPL.`,
      );
    } catch {
      if (id !== this.seq) return;
      this.results = [];
      this.renderResults();
      this.setStatus("Search failed: cannot reach the data source. Check your connection and try again.", true);
    }
  }

  private async add(index: number): Promise<void> {
    const r = this.results[index];
    if (!r) return;
    if (this.tracked().has(r.symbol)) {
      this.setStatus(`${r.symbol} is already in your watchlist.`);
      return;
    }
    try {
      await this.api.addSymbol({ ...r, alerts: [] });
      this.reset();
      this.setStatus(`Added ${r.symbol}.`);
      window.setTimeout(() => {
        if (this.status.textContent === `Added ${r.symbol}.`) this.setStatus(null);
      }, 2500);
      this.input.focus();
    } catch (err) {
      this.setStatus(String(err), true);
    }
  }

  private move(delta: number): void {
    if (!this.results.length) return;
    this.active = (this.active + delta + this.results.length) % this.results.length;
    this.renderResults();
    this.list.querySelector<HTMLElement>(`[data-index="${this.active}"]`)?.scrollIntoView({ block: "nearest" });
  }

  private renderResults(): void {
    const tracked = this.tracked();
    this.list.replaceChildren(
      ...this.results.map((r, i) => {
        const li = document.createElement("li");
        li.id = `search-result-${i}`;
        li.dataset.index = String(i);
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", String(i === this.active));
        const inList = tracked.has(r.symbol);
        li.classList.toggle("tracked", inList);
        li.innerHTML = `<span class="r-sym"></span><span class="r-name"></span><span class="r-meta"></span>`;
        li.querySelector(".r-sym")!.textContent = r.symbol;
        const name = li.querySelector<HTMLElement>(".r-name")!;
        name.textContent = r.name;
        name.title = r.name;
        li.querySelector(".r-meta")!.textContent = inList ? "In watchlist" : `${r.exchange}, ${kindLabel(r.kind)}`;
        return li;
      }),
    );
    const open = this.results.length > 0;
    this.list.hidden = !open;
    this.input.setAttribute("aria-expanded", String(open));
    if (open && this.active >= 0) this.input.setAttribute("aria-activedescendant", `search-result-${this.active}`);
    else this.input.removeAttribute("aria-activedescendant");
    this.onLayout();
  }

  private setStatus(text: string | null, error = false): void {
    this.status.hidden = text === null;
    this.status.textContent = text ?? "";
    this.status.classList.toggle("error", error);
    this.onLayout();
  }
}
