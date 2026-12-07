// Settings view shown inside the window.

import type { Api } from "./api";
import { icon } from "./icons";
import type { Settings, Theme } from "./types";
import { ZOOM_STEPS } from "./zoom";

const REFRESH_CHOICES = [5, 10, 15, 30, 60];

export class SettingsPanel {
  readonly root: HTMLElement;
  private readonly refresh: HTMLSelectElement;
  private readonly theme: HTMLSelectElement;
  private readonly zoom: HTMLSelectElement;
  private readonly paused: HTMLInputElement;
  private readonly autostart: HTMLInputElement;
  private readonly pinned: HTMLInputElement;

  constructor(
    private readonly api: Api,
    onBack: () => void,
    onZoom: (zoom: number) => void,
    onPinned: (pinned: boolean) => void,
    onTheme: (theme: Theme) => void,
  ) {
    this.root = document.createElement("section");
    this.root.className = "settings";
    this.root.setAttribute("aria-label", "Settings");
    this.root.innerHTML = `
      <div class="settings-head">
        <button type="button" class="button back">${icon("back")}<span>Back</span></button>
        <h2>Settings</h2>
      </div>
      <div class="field">
        <label for="set-theme">Theme</label>
        <select id="set-theme"><option value="Dark">Dark</option><option value="Light">Light</option></select>
      </div>
      <div class="field">
        <label for="set-refresh">Refresh every</label>
        <select id="set-refresh">${REFRESH_CHOICES.map((s) => `<option value="${s}">${s} seconds</option>`).join("")}</select>
      </div>
      <p class="hint">Closed markets are checked every 5 minutes. Cryptocurrencies trade around the clock.</p>
      <div class="field">
        <label for="set-zoom">Zoom</label>
        <select id="set-zoom">${ZOOM_STEPS.map((z) => `<option value="${z}">${Math.round(z * 100)}%</option>`).join("")}</select>
      </div>
      <p class="hint">Ctrl + plus, Ctrl + minus or Ctrl + mouse wheel change the zoom. Ctrl + 0 returns to 125%.</p>
      <label class="check"><input type="checkbox" id="set-pinned" /> Keep the window pinned (always visible)</label>
      <label class="check"><input type="checkbox" id="set-paused" /> Pause all alerts</label>
      <label class="check"><input type="checkbox" id="set-autostart" /> Start with Windows</label>
      <div class="about">
        <h3>About</h3>
        <p><span class="app-version">Stock Checker</span></p>
        <p class="muted">Market data from Yahoo Finance, an unofficial source that can change or stop working.
          Prices can be delayed (TSX and TSXV by 15 minutes) and are not investment advice.</p>
        <p class="muted">Ctrl + Shift + D shows diagnostics.</p>
      </div>`;
    const q = <T extends HTMLElement>(s: string) => this.root.querySelector<T>(s)!;
    this.refresh = q("#set-refresh");
    this.theme = q("#set-theme");
    this.zoom = q("#set-zoom");
    this.paused = q("#set-paused");
    this.autostart = q("#set-autostart");
    this.pinned = q("#set-pinned");

    q(".back").addEventListener("click", onBack);
    this.refresh.addEventListener("change", () => void api.updateSettings({ refreshSecs: Number(this.refresh.value) }));
    this.theme.addEventListener("change", () => onTheme(this.theme.value as Theme));
    this.zoom.addEventListener("change", () => onZoom(Number(this.zoom.value)));
    this.paused.addEventListener("change", () => void api.updateSettings({ alertsPaused: this.paused.checked }));
    this.pinned.addEventListener("change", () => onPinned(this.pinned.checked));
    this.autostart.addEventListener("change", async () => {
      this.autostart.checked = await api.setAutostart(this.autostart.checked);
    });
    void api.getVersion().then((v) => (q(".app-version").textContent = `Stock Checker version ${v}`));
  }

  async open(settings: Settings): Promise<void> {
    this.update(settings);
    this.setAutostart(await this.api.getAutostart());
  }

  update(settings: Settings): void {
    this.refresh.value = String(settings.refreshSecs);
    this.theme.value = settings.theme;
    this.setZoom(settings.zoom);
    this.paused.checked = settings.alertsPaused;
    this.pinned.checked = settings.pinned;
  }

  setZoom(zoom: number): void {
    const closest = ZOOM_STEPS.reduce((a, b) => (Math.abs(b - zoom) < Math.abs(a - zoom) ? b : a));
    this.zoom.value = String(closest);
  }

  setAutostart(enabled: boolean): void {
    this.autostart.checked = enabled;
  }

  setPinned(pinned: boolean): void {
    this.pinned.checked = pinned;
  }

  focus(): void {
    this.root.querySelector<HTMLElement>(".back")?.focus();
  }
}
