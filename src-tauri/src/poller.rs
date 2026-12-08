//! Periodic refresh of the watchlist, alert evaluation and tray updates.
//! Runs for the whole life of the app, whether the window is visible or not.

use crate::alerts;
use crate::provider::{now_unix, AssetKind, MarketState, ProviderError};
use crate::state::{lock, AppState};
use crate::{tray, window};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

const MAX_CONCURRENT: usize = 4;
const CLOSED_INTERVAL: u64 = 300;
const MAX_BACKOFF: u64 = 300;
/// Retry delay while no request has succeeded since launch: at Windows
/// sign-in the network is often not ready yet, and the backoff would
/// otherwise leave the tray icon grey for minutes.
const WARM_UP_RETRY: u64 = 10;

/// Seconds to wait before the next request for a symbol. `warming_up` is
/// true until the first successful request since launch.
pub fn interval_for(refresh_secs: u32, market: Option<MarketState>, failures: u32, warming_up: bool) -> u64 {
    let base = refresh_secs as u64;
    if failures > 0 {
        if warming_up {
            return WARM_UP_RETRY;
        }
        return (base.saturating_mul(1u64 << failures.min(6))).min(MAX_BACKOFF);
    }
    match market {
        Some(MarketState::Closed) => CLOSED_INTERVAL,
        _ => base,
    }
}

pub async fn run(app: AppHandle, state: Arc<AppState>) {
    let limiter = Arc::new(Semaphore::new(MAX_CONCURRENT));
    let mut last_stale = false;
    let mut tick: u64 = 0;
    loop {
        let force = std::mem::take(&mut *lock(&state.force_refresh));
        let due = due_symbols(&state, force);
        if !due.is_empty() {
            refresh(&app, &state, &limiter, due).await;
            after_refresh(&app, &state);
        } else if force {
            emit_snapshot(&app, &state);
        }

        // Staleness can change without any new data.
        let stale = state.snapshot().stale;
        if stale != last_stale {
            last_stale = stale;
            emit_snapshot(&app, &state);
        }

        // Keep the window in its corner if the screen layout changed.
        tick += 1;
        if tick % 5 == 0 {
            window::reposition(&app);
        }

        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(1)) => {}
            _ = state.wake.notified() => {}
        }
    }
}

fn due_symbols(state: &AppState, force: bool) -> Vec<(String, AssetKind)> {
    let warming_up = lock(&state.diagnostics).ok_count == 0;
    let settings = lock(&state.settings);
    let quotes = lock(&state.quotes);
    let now = Instant::now();
    settings
        .watchlist
        .iter()
        .filter(|item| {
            let Some(entry) = quotes.get(&item.symbol) else { return true };
            let Some(last) = entry.last_attempt else { return true };
            if force {
                return true;
            }
            let market = entry.quote.as_ref().map(|q| q.market_state);
            let wait = interval_for(settings.refresh_secs, market, entry.failures, warming_up);
            now.duration_since(last) >= Duration::from_secs(wait)
        })
        .map(|item| (item.symbol.clone(), item.kind))
        .collect()
}

async fn refresh(app: &AppHandle, state: &Arc<AppState>, limiter: &Arc<Semaphore>, due: Vec<(String, AssetKind)>) {
    {
        let mut quotes = lock(&state.quotes);
        for (symbol, _) in &due {
            quotes.entry(symbol.clone()).or_default().last_attempt = Some(Instant::now());
        }
    }

    let mut tasks = JoinSet::new();
    for (symbol, kind) in due {
        let state = state.clone();
        let limiter = limiter.clone();
        tasks.spawn(async move {
            let _permit = limiter.acquire_owned().await;
            let started = Instant::now();
            let result = state.provider.fetch_quote(&symbol, kind).await;
            (symbol, result, started.elapsed())
        });
    }

    let mut fresh = Vec::new();
    while let Some(joined) = tasks.join_next().await {
        let Ok((symbol, result, elapsed)) = joined else { continue };
        let mut quotes = lock(&state.quotes);
        let mut diag = lock(&state.diagnostics);
        diag.last_latency_ms = Some(elapsed.as_millis() as u64);
        let entry = quotes.entry(symbol.clone()).or_default();
        match result {
            Ok(quote) => {
                diag.ok_count += 1;
                entry.quote = Some(quote);
                entry.error = None;
                entry.failures = 0;
                entry.last_success = Some(now_unix());
                fresh.push(symbol);
            }
            Err(e) => {
                diag.error_count += 1;
                entry.failures = entry.failures.saturating_add(1);
                entry.error = Some(e.to_string());
                entry.source_error = matches!(e, ProviderError::Network(_) | ProviderError::RateLimited);
                // Only source-wide problems get the banner; a bad symbol shows on its row.
                match e {
                    ProviderError::Network(_) => {
                        *lock(&state.last_error) = Some("Cannot reach Yahoo Finance. Showing the last known prices.".into())
                    }
                    ProviderError::RateLimited => *lock(&state.last_error) = Some(e.to_string()),
                    _ => {}
                }
            }
        }
    }

    // Clear the global error once no symbol fails because of the source.
    let all_ok = lock(&state.quotes).values().all(|e| e.failures == 0 || !e.source_error);
    if all_ok {
        *lock(&state.last_error) = None;
    }

    check_alerts(app, state, &fresh);
}

fn check_alerts(app: &AppHandle, state: &AppState, fresh: &[String]) {
    let mut fired = Vec::new();
    let mut changed = false;
    {
        let mut settings = lock(&state.settings);
        if settings.alerts_paused {
            return;
        }
        let quotes = lock(&state.quotes);
        for item in settings.watchlist.iter_mut().filter(|i| fresh.contains(&i.symbol)) {
            let Some(q) = quotes.get(&item.symbol).and_then(|e| e.quote.as_ref()) else { continue };
            let before: Vec<bool> = item.alerts.iter().map(|r| r.armed).collect();
            for rule in alerts::evaluate(&mut item.alerts, q.price, q.change_percent) {
                let decimals = q.price_hint as usize;
                fired.push((
                    format!("{} {:.*} {} ({:+.2}%)", q.symbol, decimals, q.price, q.currency, q.change_percent),
                    alerts::describe(&rule, &q.currency, decimals),
                ));
            }
            let after: Vec<bool> = item.alerts.iter().map(|r| r.armed).collect();
            changed |= before != after;
        }
    }
    if changed {
        state.save_settings();
    }
    for (title, body) in fired {
        let _ = app.notification().builder().title(title).body(body).show();
    }
}

fn after_refresh(app: &AppHandle, state: &AppState) {
    tray::update(app, state);
    emit_snapshot(app, state);
}

/// Sends fresh data to the interface only while the window is visible; the
/// interface asks for a snapshot when it is shown again.
pub fn emit_snapshot(app: &AppHandle, state: &AppState) {
    if lock(&state.window).visible {
        let _ = app.emit("snapshot", state.snapshot());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn intervals() {
        assert_eq!(interval_for(15, Some(MarketState::Open), 0, false), 15);
        assert_eq!(interval_for(15, Some(MarketState::Always), 0, false), 15);
        assert_eq!(interval_for(15, Some(MarketState::Closed), 0, false), 300);
        assert_eq!(interval_for(15, None, 0, false), 15);
        assert_eq!(interval_for(15, Some(MarketState::Open), 1, false), 30);
        assert_eq!(interval_for(15, Some(MarketState::Open), 2, false), 60);
        assert_eq!(interval_for(15, Some(MarketState::Open), 10, false), 300);
    }

    #[test]
    fn retries_quickly_until_the_first_success() {
        assert_eq!(interval_for(15, None, 1, true), 10);
        assert_eq!(interval_for(15, None, 8, true), 10);
        // Without failures the warm-up changes nothing.
        assert_eq!(interval_for(15, None, 0, true), 15);
    }
}
