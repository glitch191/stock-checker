//! Commands called by the interface.

use crate::alerts::{AlertKind, AlertRule};
use crate::provider::{ChartRange, History, SearchResult};
use crate::settings::{Holding, Theme, WatchItem, MAX_SYMBOLS};
use crate::state::{lock, AppState, Snapshot};
use crate::{poller, tray, window};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, State};

type AppStateRef<'a> = State<'a, Arc<AppState>>;

fn changed(app: &AppHandle, state: &AppState) {
    state.save_settings();
    tray::update(app, state);
    poller::emit_snapshot(app, state);
}

#[tauri::command]
pub fn get_snapshot(state: AppStateRef<'_>) -> Snapshot {
    state.snapshot()
}

#[tauri::command]
pub async fn search(query: String, state: AppStateRef<'_>) -> Result<Vec<SearchResult>, String> {
    let query = query.trim();
    if query.chars().count() < 2 {
        return Ok(Vec::new());
    }
    state.provider.search(query).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_history(
    symbol: String,
    range: ChartRange,
    detail: Option<bool>,
    state: AppStateRef<'_>,
) -> Result<History, String> {
    state
        .provider
        .fetch_history(&symbol, range, detail.unwrap_or(false))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn add_symbol(item: WatchItem, app: AppHandle, state: AppStateRef<'_>) -> Result<(), String> {
    {
        let mut settings = lock(&state.settings);
        if settings.watchlist.iter().any(|i| i.symbol.eq_ignore_ascii_case(&item.symbol)) {
            return Err(format!("{} is already in your watchlist.", item.symbol));
        }
        if settings.watchlist.len() >= MAX_SYMBOLS {
            return Err(format!("The watchlist is limited to {MAX_SYMBOLS} symbols. Remove one to add another."));
        }
        settings.watchlist.push(WatchItem { alerts: Vec::new(), holding: None, ..item });
    }
    changed(&app, &state);
    state.request_refresh();
    Ok(())
}

#[tauri::command]
pub fn remove_symbol(symbol: String, app: AppHandle, state: AppStateRef<'_>) {
    lock(&state.settings).watchlist.retain(|i| i.symbol != symbol);
    lock(&state.quotes).remove(&symbol);
    changed(&app, &state);
}

#[tauri::command]
pub fn move_symbol(symbol: String, to_index: usize, app: AppHandle, state: AppStateRef<'_>) {
    {
        let mut settings = lock(&state.settings);
        let list = &mut settings.watchlist;
        if let Some(from) = list.iter().position(|i| i.symbol == symbol) {
            let item = list.remove(from);
            let to = to_index.min(list.len());
            list.insert(to, item);
        }
    }
    changed(&app, &state);
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertInput {
    pub id: Option<u64>,
    pub kind: AlertKind,
    pub value: f64,
}

#[tauri::command]
pub fn set_alerts(symbol: String, rules: Vec<AlertInput>, app: AppHandle, state: AppStateRef<'_>) -> Result<(), String> {
    if rules.iter().any(|r| !r.value.is_finite()) {
        return Err("Enter a number for each alert.".into());
    }
    {
        let mut settings = lock(&state.settings);
        let mut next_id = settings.next_alert_id();
        let Some(item) = settings.watchlist.iter_mut().find(|i| i.symbol == symbol) else {
            return Err(format!("{symbol} is not in your watchlist."));
        };
        let previous = std::mem::take(&mut item.alerts);
        item.alerts = rules
            .into_iter()
            .map(|r| {
                // Keep the armed state of an unchanged rule.
                let kept = r.id.and_then(|id| previous.iter().find(|p| p.id == id && p.kind == r.kind && p.value == r.value));
                match kept {
                    Some(p) => p.clone(),
                    None => {
                        let id = next_id;
                        next_id += 1;
                        AlertRule { id, kind: r.kind, value: r.value, armed: true }
                    }
                }
            })
            .collect();
    }
    changed(&app, &state);
    state.request_refresh();
    Ok(())
}

/// Sets or clears (`None`) the position held in a symbol.
#[tauri::command]
pub fn set_holding(symbol: String, holding: Option<Holding>, app: AppHandle, state: AppStateRef<'_>) -> Result<(), String> {
    if let Some(h) = holding {
        if !h.quantity.is_finite() || h.quantity <= 0.0 {
            return Err("Enter a quantity greater than zero.".into());
        }
        if !h.is_valid() {
            return Err("Enter an average cost of zero or more, or leave it empty.".into());
        }
    }
    {
        let mut settings = lock(&state.settings);
        let Some(item) = settings.watchlist.iter_mut().find(|i| i.symbol == symbol) else {
            return Err(format!("{symbol} is not in your watchlist."));
        };
        item.holding = holding;
    }
    changed(&app, &state);
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    pub refresh_secs: Option<u32>,
    pub zoom: Option<f64>,
    pub alerts_paused: Option<bool>,
    pub pinned: Option<bool>,
    pub theme: Option<Theme>,
    pub chart_range: Option<ChartRange>,
    pub portfolio_mode: Option<bool>,
}

#[tauri::command]
pub fn update_settings(patch: SettingsPatch, app: AppHandle, state: AppStateRef<'_>) {
    if let Some(pinned) = patch.pinned {
        window::set_pinned(&app, &state, pinned);
    }
    {
        let mut settings = lock(&state.settings);
        if let Some(v) = patch.refresh_secs {
            settings.refresh_secs = v;
        }
        if let Some(v) = patch.zoom {
            settings.zoom = v;
        }
        if let Some(v) = patch.alerts_paused {
            settings.alerts_paused = v;
        }
        if let Some(v) = patch.portfolio_mode {
            settings.portfolio_mode = v;
        }
        if let Some(v) = patch.chart_range {
            settings.chart_range = v;
        }
        if let Some(v) = patch.theme {
            settings.theme = v;
        }
        settings.sanitize();
    }
    state.save_settings();
    state.wake.notify_one();
}

#[tauri::command]
pub fn get_autostart(app: AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
pub fn set_autostart(enabled: bool, app: AppHandle) -> bool {
    tray::set_autostart(&app, enabled)
}

#[tauri::command]
pub fn refresh_now(state: AppStateRef<'_>) {
    state.request_refresh();
}

#[tauri::command]
pub fn hide_window(app: AppHandle) {
    window::hide(&app);
}

#[tauri::command]
pub fn fit_window(width: f64, height: f64, app: AppHandle) -> f64 {
    window::fit(&app, width, height)
}

#[tauri::command]
pub fn frontend_ready(app: AppHandle) {
    window::frontend_ready(&app);
}

#[tauri::command]
pub fn dismiss_warning(state: AppStateRef<'_>) {
    *lock(&state.settings_warning) = None;
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsView {
    pub last_latency_ms: Option<u64>,
    pub ok_count: u64,
    pub error_count: u64,
    pub next_refresh_in: Option<u64>,
}

#[tauri::command]
pub fn get_diagnostics(state: AppStateRef<'_>) -> DiagnosticsView {
    let refresh = lock(&state.settings).refresh_secs as u64;
    let warming_up = lock(&state.diagnostics).ok_count == 0;
    let next = lock(&state.quotes)
        .values()
        .filter_map(|e| {
            let market = e.quote.as_ref().map(|q| q.market_state);
            let wait = poller::interval_for(refresh as u32, market, e.failures, warming_up);
            e.last_attempt.map(|t| wait.saturating_sub(t.elapsed().as_secs()))
        })
        .min();
    let diag = lock(&state.diagnostics);
    DiagnosticsView {
        last_latency_ms: diag.last_latency_ms,
        ok_count: diag.ok_count,
        error_count: diag.error_count,
        next_refresh_in: next,
    }
}
