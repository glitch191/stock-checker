//! Persistent settings stored as JSON in the app config folder.

use crate::alerts::AlertRule;
use crate::provider::{AssetKind, ChartRange};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::Path;

pub const MAX_SYMBOLS: usize = 30;
pub const MIN_REFRESH: u32 = 5;
pub const MAX_REFRESH: u32 = 60;
pub const DEFAULT_ZOOM: f64 = 1.25;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatchItem {
    pub symbol: String,
    pub name: String,
    pub exchange: String,
    pub kind: AssetKind,
    #[serde(default)]
    pub alerts: Vec<AlertRule>,
    /// Position held in this symbol, for the portfolio view.
    #[serde(default)]
    pub holding: Option<Holding>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Holding {
    /// Units held; fractions are allowed (cryptocurrencies).
    pub quantity: f64,
    /// Average cost per unit in the symbol's currency, when known.
    #[serde(default)]
    pub unit_cost: Option<f64>,
}

impl Holding {
    pub fn is_valid(&self) -> bool {
        self.quantity.is_finite() && self.quantity > 0.0 && self.unit_cost.is_none_or(|c| c.is_finite() && c >= 0.0)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub version: u32,
    pub watchlist: Vec<WatchItem>,
    pub refresh_secs: u32,
    pub zoom: f64,
    pub pinned: bool,
    pub alerts_paused: bool,
    pub theme: Theme,
    pub chart_range: ChartRange,
    pub portfolio_mode: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
pub enum Theme {
    #[default]
    Dark,
    Light,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: 1,
            watchlist: Vec::new(),
            refresh_secs: 15,
            zoom: DEFAULT_ZOOM,
            pinned: false,
            alerts_paused: false,
            theme: Theme::Dark,
            chart_range: ChartRange::Day,
            portfolio_mode: false,
        }
    }
}

impl Settings {
    /// Brings values back into their valid ranges.
    pub fn sanitize(&mut self) {
        self.refresh_secs = self.refresh_secs.clamp(MIN_REFRESH, MAX_REFRESH);
        if !self.zoom.is_finite() {
            self.zoom = DEFAULT_ZOOM;
        }
        self.zoom = (self.zoom.clamp(1.0, 2.0) * 100.0).round() / 100.0;
        let mut seen = std::collections::HashSet::new();
        self.watchlist
            .retain(|item| !item.symbol.trim().is_empty() && seen.insert(item.symbol.to_uppercase()));
        self.watchlist.truncate(MAX_SYMBOLS);
        self.sort_watchlist();
        for item in &mut self.watchlist {
            item.alerts.retain(|r| r.value.is_finite());
            if item.holding.is_some_and(|h| !h.is_valid()) {
                item.holding = None;
            }
        }
    }

/// The watchlist is always in alphabetical order of symbol, so the window and
    /// the tray tooltip list the symbols in the same order.
    pub fn sort_watchlist(&mut self) {
        self.watchlist.sort_by_cached_key(|i| i.symbol.to_uppercase());
    }

    pub fn next_alert_id(&self) -> u64 {
        self.watchlist
            .iter()
            .flat_map(|i| i.alerts.iter().map(|a| a.id))
            .max()
            .unwrap_or(0)
            + 1
    }
}

/// Loads settings. A missing file gives defaults; a corrupt file is kept aside
/// as `settings.corrupt.json` and defaults are used, with a warning to show.
pub fn load(path: &Path) -> (Settings, Option<String>) {
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return (Settings::default(), None),
        Err(e) => {
            return (
                Settings::default(),
                Some(format!("Could not read the settings file ({e}). Default settings are in use.")),
            )
        }
    };
    match serde_json::from_str::<Settings>(&text) {
        Ok(mut s) => {
            s.sanitize();
            (s, None)
        }
        Err(_) => {
            let backup = path.with_file_name("settings.corrupt.json");
            let _ = fs::rename(path, &backup);
            (
                Settings::default(),
                Some("The settings file was damaged and has been reset. A copy was saved as settings.corrupt.json.".into()),
            )
        }
    }
}

/// Writes to a temporary file first, then replaces the old file in one step.
pub fn save(path: &Path, settings: &Settings) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(io::Error::other)?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json)?;
    fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::alerts::AlertKind;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("stock-checker-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn item(symbol: &str) -> WatchItem {
        WatchItem { symbol: symbol.into(), name: symbol.into(), exchange: "NASDAQ".into(), kind: AssetKind::Stock, alerts: vec![], holding: None }
    }

    #[test]
    fn round_trip() {
        let dir = temp_dir("roundtrip");
        let path = dir.join("settings.json");
        let mut s = Settings::default();
        s.watchlist.push(item("AAPL"));
        s.watchlist[0].alerts.push(AlertRule { id: 1, kind: AlertKind::PriceAbove, value: 200.0, armed: true });
        s.pinned = true;
        s.watchlist[0].holding = Some(Holding { quantity: 2.5, unit_cost: Some(180.0) });
        s.portfolio_mode = true;
        save(&path, &s).unwrap();
        let (loaded, warning) = load(&path);
        assert_eq!(loaded, s);
        assert!(warning.is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_file_gives_defaults() {
        let dir = temp_dir("missing");
        let (s, warning) = load(&dir.join("settings.json"));
        assert_eq!(s, Settings::default());
        assert!(warning.is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_file_is_reset_and_kept() {
        let dir = temp_dir("corrupt");
        let path = dir.join("settings.json");
        fs::write(&path, "{ not json").unwrap();
        let (s, warning) = load(&path);
        assert_eq!(s, Settings::default());
        assert!(warning.is_some());
        assert!(dir.join("settings.corrupt.json").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sanitize_clamps_and_dedupes() {
        let mut s = Settings { refresh_secs: 1, zoom: 9.0, ..Settings::default() };
        s.watchlist = vec![item("AAPL"), item("aapl"), item("MSFT")];
        for i in 0..40 {
            s.watchlist.push(item(&format!("X{i}")));
        }
        s.sanitize();
        assert_eq!(s.refresh_secs, MIN_REFRESH);
        assert_eq!(s.zoom, 2.0);
        assert_eq!(s.watchlist.len(), MAX_SYMBOLS);
        assert_eq!(s.watchlist[1].symbol, "MSFT");
    }

    #[test]
    fn sanitize_sorts_by_symbol() {
        let mut s = Settings::default();
        s.watchlist = vec![item("SHOP.TO"), item("btc-usd"), item("AAPL"), item("NVDA")];
        s.sanitize();
        let order: Vec<&str> = s.watchlist.iter().map(|i| i.symbol.as_str()).collect();
        assert_eq!(order, ["AAPL", "btc-usd", "NVDA", "SHOP.TO"]);
    }

    #[test]
    fn sanitize_drops_invalid_holdings() {
        let mut s = Settings::default();
        s.watchlist = vec![item("A"), item("B"), item("C"), item("D")];
        s.watchlist[0].holding = Some(Holding { quantity: 0.0, unit_cost: None });
        s.watchlist[1].holding = Some(Holding { quantity: 3.0, unit_cost: Some(-1.0) });
        s.watchlist[2].holding = Some(Holding { quantity: f64::NAN, unit_cost: None });
        s.watchlist[3].holding = Some(Holding { quantity: 0.5, unit_cost: None });
        s.sanitize();
        assert_eq!(s.watchlist[0].holding, None);
        assert_eq!(s.watchlist[1].holding, None);
        assert_eq!(s.watchlist[2].holding, None);
        assert_eq!(s.watchlist[3].holding, Some(Holding { quantity: 0.5, unit_cost: None }));
    }

    #[test]
    fn older_settings_without_holdings_still_load() {
        let json = r#"{"watchlist":[{"symbol":"AAPL","name":"Apple","exchange":"NASDAQ","kind":"Stock"}]}"#;
        let s: Settings = serde_json::from_str(json).unwrap();
        assert_eq!(s.watchlist[0].holding, None);
        assert!(!s.portfolio_mode);
    }
}
