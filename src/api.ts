// Bridge to the Rust backend. Outside Tauri (plain browser, used for layout
// checks and screenshots) a mock with fictional data is used instead.

import type {
  AlertInput,
  Holding,
  AppEvent,
  ChartRange,
  Diagnostics,
  History,
  SearchResult,
  SettingsPatch,
  Snapshot,
  WatchItem,
} from "./types";

export interface Api {
  getSnapshot(): Promise<Snapshot>;
  search(query: string): Promise<SearchResult[]>;
  /** `detail` asks for one point per day on long periods (large chart). */
  getHistory(symbol: string, range: ChartRange, detail?: boolean): Promise<History>;
  addSymbol(item: WatchItem): Promise<void>;
  removeSymbol(symbol: string): Promise<void>;
  moveSymbol(symbol: string, toIndex: number): Promise<void>;
  setAlerts(symbol: string, rules: AlertInput[]): Promise<void>;
  setHolding(symbol: string, holding: Holding | null): Promise<void>;
  updateSettings(patch: SettingsPatch): Promise<void>;
  getAutostart(): Promise<boolean>;
  setAutostart(enabled: boolean): Promise<boolean>;
  refreshNow(): Promise<void>;
  hideWindow(): Promise<void>;
  fitWindow(width: number, height: number): Promise<number>;
  frontendReady(): Promise<void>;
  dismissWarning(): Promise<void>;
  getDiagnostics(): Promise<Diagnostics>;
  getVersion(): Promise<string>;
  on<T>(event: AppEvent, handler: (payload: T) => void): void;
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function createTauriApi(): Promise<Api> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  const { getVersion } = await import("@tauri-apps/api/app");
  return {
    getSnapshot: () => invoke("get_snapshot"),
    search: (query) => invoke("search", { query }),
    getHistory: (symbol, range, detail = false) => invoke("get_history", { symbol, range, detail }),
    addSymbol: (item) => invoke("add_symbol", { item }),
    removeSymbol: (symbol) => invoke("remove_symbol", { symbol }),
    moveSymbol: (symbol, toIndex) => invoke("move_symbol", { symbol, toIndex }),
    setAlerts: (symbol, rules) => invoke("set_alerts", { symbol, rules }),
    setHolding: (symbol, holding) => invoke("set_holding", { symbol, holding }),
    updateSettings: (patch) => invoke("update_settings", { patch }),
    getAutostart: () => invoke("get_autostart"),
    setAutostart: (enabled) => invoke("set_autostart", { enabled }),
    refreshNow: () => invoke("refresh_now"),
    hideWindow: () => invoke("hide_window"),
    fitWindow: (width, height) => invoke("fit_window", { width, height }),
    frontendReady: () => invoke("frontend_ready"),
    dismissWarning: () => invoke("dismiss_warning"),
    getDiagnostics: () => invoke("get_diagnostics"),
    getVersion,
    on: (event, handler) => {
      void listen(event, (e) => handler(e.payload as never));
    },
  };
}

export async function createApi(): Promise<Api> {
  if (isTauri()) return createTauriApi();
  const { createMockApi } = await import("./mock");
  return createMockApi();
}
