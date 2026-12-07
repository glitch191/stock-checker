//! Shared application state and the snapshot sent to the interface.

use crate::provider::{now_unix, Provider, Quote};
use crate::settings::{self, Settings, WatchItem};
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Instant;
use tokio::sync::Notify;

#[derive(Default)]
pub struct QuoteEntry {
    pub quote: Option<Quote>,
    pub error: Option<String>,
    pub last_attempt: Option<Instant>,
    pub last_success: Option<i64>,
    pub failures: u32,
    /// The last failure came from the data source (network, rate limit), not the symbol.
    pub source_error: bool,
}

#[derive(Default)]
pub struct Diagnostics {
    pub last_latency_ms: Option<u64>,
    pub ok_count: u64,
    pub error_count: u64,
}

pub struct WindowFlags {
    pub visible: bool,
    /// Set once the window actually received focus after being shown, so a
    /// focus loss caused by Windows refusing activation does not hide it.
    pub had_focus: bool,
    pub last_hidden: Option<Instant>,
    pub ready: bool,
    pub show_when_ready: bool,
}

pub struct AppState {
    pub provider: Provider,
    pub settings: Mutex<Settings>,
    pub settings_path: PathBuf,
    pub settings_warning: Mutex<Option<String>>,
    pub quotes: Mutex<HashMap<String, QuoteEntry>>,
    pub last_error: Mutex<Option<String>>,
    pub diagnostics: Mutex<Diagnostics>,
    pub window: Mutex<WindowFlags>,
    /// Wakes the poller; `force_refresh` makes every symbol due.
    pub wake: Notify,
    pub force_refresh: Mutex<bool>,
}

/// Locks a mutex even if a previous holder panicked.
pub fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub item: WatchItem,
    pub quote: Option<Quote>,
    pub error: Option<String>,
    pub stale: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub settings: Settings,
    pub rows: Vec<Row>,
    pub last_update: Option<i64>,
    pub stale: bool,
    pub error: Option<String>,
    pub demo: bool,
    pub settings_warning: Option<String>,
}

impl AppState {
    pub fn new(provider: Provider, settings_path: PathBuf, show_when_ready: bool) -> Self {
        let (settings, warning) = settings::load(&settings_path);
        Self {
            provider,
            settings: Mutex::new(settings),
            settings_path,
            settings_warning: Mutex::new(warning),
            quotes: Mutex::new(HashMap::new()),
            last_error: Mutex::new(None),
            diagnostics: Mutex::new(Diagnostics::default()),
            window: Mutex::new(WindowFlags { visible: false, had_focus: false, last_hidden: None, ready: false, show_when_ready }),
            wake: Notify::new(),
            force_refresh: Mutex::new(false),
        }
    }

    pub fn save_settings(&self) {
        let snapshot = lock(&self.settings).clone();
        if let Err(e) = settings::save(&self.settings_path, &snapshot) {
            *lock(&self.settings_warning) = Some(format!("Could not save settings ({e})."));
        }
    }

    pub fn request_refresh(&self) {
        *lock(&self.force_refresh) = true;
        self.wake.notify_one();
    }

    /// A row is stale after three refresh intervals without a successful update.
    pub fn snapshot(&self) -> Snapshot {
        let settings = lock(&self.settings).clone();
        let quotes = lock(&self.quotes);
        let now = now_unix();
        let stale_after = settings.refresh_secs as i64 * 3;
        let mut last_update: Option<i64> = None;
        let rows: Vec<Row> = settings
            .watchlist
            .iter()
            .map(|item| {
                let entry = quotes.get(&item.symbol);
                let last_success = entry.and_then(|e| e.last_success);
                if let Some(t) = last_success {
                    last_update = Some(last_update.map_or(t, |u| u.max(t)));
                }
                let failing = entry.map(|e| e.failures > 0).unwrap_or(false);
                Row {
                    item: item.clone(),
                    quote: entry.and_then(|e| e.quote.clone()),
                    error: entry.and_then(|e| e.error.clone()),
                    stale: failing && last_success.map(|t| now - t > stale_after).unwrap_or(true),
                }
            })
            .collect();
        let stale = !rows.is_empty() && rows.iter().all(|r| r.stale);
        Snapshot {
            settings,
            rows,
            last_update,
            stale,
            error: lock(&self.last_error).clone(),
            demo: self.provider.is_demo(),
            settings_warning: lock(&self.settings_warning).clone(),
        }
    }
}
