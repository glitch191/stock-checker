// Shapes shared with the Rust backend (camelCase JSON).

export type AssetKind = "Stock" | "Etf" | "Crypto";
export type MarketState = "Pre" | "Open" | "Post" | "Closed" | "Always";
export type Theme = "Dark" | "Light";
export type ChartRange = "Day" | "FiveDays" | "Month" | "Ytd" | "Year" | "FiveYears" | "All";
export type AlertKind = "PriceAbove" | "PriceBelow" | "ChangeAbove" | "ChangeBelow";

export interface AlertRule {
  id: number;
  kind: AlertKind;
  value: number;
  armed: boolean;
}

export interface AlertInput {
  id: number | null;
  kind: AlertKind;
  value: number;
}

export interface WatchItem {
  symbol: string;
  name: string;
  exchange: string;
  kind: AssetKind;
  alerts: AlertRule[];
  holding?: Holding | null;
}

/** Position held in a symbol: units and average cost per unit (its currency). */
export interface Holding {
  quantity: number;
  unitCost: number | null;
}

export interface SearchResult {
  symbol: string;
  name: string;
  exchange: string;
  kind: AssetKind;
}

export interface Quote {
  symbol: string;
  name: string;
  currency: string;
  exchange: string;
  kind: AssetKind;
  price: number;
  referencePrice: number;
  change: number;
  changePercent: number;
  dayHigh: number | null;
  dayLow: number | null;
  marketState: MarketState;
  delayedMinutes: number | null;
  priceHint: number;
  points: [number, number][];
  marketTime: number;
}

export interface Settings {
  version: number;
  watchlist: WatchItem[];
  refreshSecs: number;
  zoom: number;
  pinned: boolean;
  alertsPaused: boolean;
  theme: Theme;
  chartRange: ChartRange;
  portfolioMode: boolean;
}

export interface Row {
  item: WatchItem;
  quote: Quote | null;
  error: string | null;
  stale: boolean;
}

export interface Snapshot {
  settings: Settings;
  rows: Row[];
  lastUpdate: number | null;
  stale: boolean;
  error: string | null;
  demo: boolean;
  settingsWarning: string | null;
}

export interface SettingsPatch {
  refreshSecs?: number;
  zoom?: number;
  alertsPaused?: boolean;
  pinned?: boolean;
  theme?: Theme;
  chartRange?: ChartRange;
  portfolioMode?: boolean;
}

export interface Diagnostics {
  lastLatencyMs: number | null;
  okCount: number;
  errorCount: number;
  nextRefreshIn: number | null;
}

export type AppEvent =
  | "snapshot"
  | "window-shown"
  | "window-hidden"
  | "open-settings"
  | "pinned-changed"
  | "autostart-changed";

export interface History {
  symbol: string;
  range: ChartRange;
  /** Price at the start of the period. */
  referencePrice: number;
  points: [number, number][];
}
