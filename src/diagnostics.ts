// Diagnostics overlay (Ctrl + Shift + D): display refresh rate, frame times and
// data source statistics. The frame loop only runs while the overlay is open.

import type { Api } from "./api";

const SAMPLES = 240;

export class DiagnosticsPanel {
  readonly root: HTMLElement;
  private frames: number[] = [];
  private last = 0;
  private raf = 0;
  private timer = 0;
  private sourceText = "";

  constructor(private readonly api: Api, private readonly onLayout: () => void) {
    this.root = document.createElement("div");
    this.root.className = "diagnostics";
    this.root.hidden = true;
    this.root.setAttribute("aria-live", "off");
  }

  get open(): boolean {
    return !this.root.hidden;
  }

  toggle(): void {
    if (this.open) this.stop();
    else this.start();
    this.onLayout();
  }

  private start(): void {
    this.root.hidden = false;
    this.frames = [];
    this.last = 0;
    const loop = (t: number) => {
      if (this.last) {
        this.frames.push(t - this.last);
        if (this.frames.length > SAMPLES) this.frames.shift();
      }
      this.last = t;
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
    const poll = async () => {
      const d = await this.api.getDiagnostics();
      this.sourceText =
        `Last request ${d.lastLatencyMs ?? "n/a"} ms | ok ${d.okCount}, errors ${d.errorCount}` +
        ` | next refresh ${d.nextRefreshIn ?? "n/a"} s`;
      this.render();
    };
    void poll();
    this.timer = window.setInterval(poll, 1000);
  }

  private stop(): void {
    this.root.hidden = true;
    cancelAnimationFrame(this.raf);
    window.clearInterval(this.timer);
  }

  private render(): void {
    const sorted = [...this.frames].sort((a, b) => a - b);
    let display = "measuring";
    if (sorted.length > 30) {
      const median = sorted[Math.floor(sorted.length / 2)];
      const avg = this.frames.reduce((a, b) => a + b, 0) / this.frames.length;
      const worst = sorted.slice(Math.floor(sorted.length * 0.99));
      const worstAvg = worst.reduce((a, b) => a + b, 0) / worst.length;
      display = `Display ${Math.round(1000 / median)} Hz | frame ${avg.toFixed(2)} ms avg, worst 1% ${worstAvg.toFixed(2)} ms`;
    }
    this.root.textContent = `${display}\n${this.sourceText}`;
  }
}
