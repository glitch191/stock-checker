//! Notification area icon: menu, click handling, tooltip summary and the
//! up / down / neutral icon state.

use crate::state::{lock, AppState};
use crate::{autostart, window};
use std::sync::{Arc, Mutex};
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_autostart::ManagerExt;

const TRAY_ID: &str = "main";
/// Windows truncates notification area tooltips at 127 characters.
pub const TOOLTIP_LIMIT: usize = 127;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IconState {
    Up,
    Down,
    Neutral,
}

/// Menu entries whose checked state follows the settings.
pub struct TrayMenu {
    pub pin: CheckMenuItem<Wry>,
    pub autostart: CheckMenuItem<Wry>,
    pub icon_state: Mutex<Option<(IconState, u32)>>,
}

fn icon_bytes(state: IconState, size: u32) -> &'static [u8] {
    macro_rules! pick {
        ($name:literal) => {
            match size {
                0..=16 => include_bytes!(concat!("../icons/tray/", $name, "-16.png")).as_slice(),
                17..=20 => include_bytes!(concat!("../icons/tray/", $name, "-20.png")).as_slice(),
                21..=24 => include_bytes!(concat!("../icons/tray/", $name, "-24.png")).as_slice(),
                _ => include_bytes!(concat!("../icons/tray/", $name, "-32.png")).as_slice(),
            }
        };
    }
    match state {
        IconState::Up => pick!("up"),
        IconState::Down => pick!("down"),
        IconState::Neutral => pick!("neutral"),
    }
}

/// Icon size in physical pixels for the primary monitor scale (16 px at 100 %).
fn icon_size(app: &AppHandle) -> u32 {
    let scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);
    (16.0 * scale).round() as u32
}

pub fn create(app: &AppHandle, state: &Arc<AppState>) -> tauri::Result<()> {
    let pinned = lock(&state.settings).pinned;
    let autostart_on = app.autolaunch().is_enabled().unwrap_or(false);

    let show = MenuItem::with_id(app, "show", "Show/Hide", true, None::<&str>)?;
    let pin = CheckMenuItem::with_id(app, "pin", "Pin window", true, pinned, None::<&str>)?;
    let refresh = MenuItem::with_id(app, "refresh", "Refresh now", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?;
    let autostart_label = if autostart::AVAILABLE { "Start with Windows" } else { "Start with Windows (installed app only)" };
    let autostart = CheckMenuItem::with_id(app, "autostart", autostart_label, autostart::AVAILABLE, autostart_on, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &show,
            &pin,
            &refresh,
            &settings,
            &PredefinedMenuItem::separator(app)?,
            &autostart,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;

    let size = icon_size(app);
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(Image::from_bytes(icon_bytes(IconState::Neutral, size))?)
        .tooltip("Stock Checker")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                window::toggle_from_tray(tray.app_handle());
            }
        })
        .build(app)?;

    app.manage(TrayMenu { pin, autostart, icon_state: Mutex::new(Some((IconState::Neutral, size))) });
    Ok(())
}

fn on_menu(app: &AppHandle, id: &str) {
    let state = app.state::<Arc<AppState>>();
    match id {
        "show" => window::toggle(app),
        "pin" => {
            let pinned = !lock(&state.settings).pinned;
            window::set_pinned(app, &state, pinned);
        }
        "refresh" => state.request_refresh(),
        "settings" => {
            window::show(app, true);
            let _ = app.emit("open-settings", ());
        }
        "autostart" => {
            let enabled = app.autolaunch().is_enabled().unwrap_or(false);
            set_autostart(app, !enabled);
        }
        "quit" => app.exit(0),
        _ => {}
    }
}

pub fn set_autostart(app: &AppHandle, enabled: bool) -> bool {
    let launcher = app.autolaunch();
    // A development build would point the entry to itself: leave it as it is.
    if autostart::AVAILABLE {
        let _ = if enabled { launcher.enable() } else { launcher.disable() };
    }
    let actual = launcher.is_enabled().unwrap_or(false);
    if let Some(menu) = app.try_state::<TrayMenu>() {
        let _ = menu.autostart.set_checked(actual);
    }
    let _ = app.emit("autostart-changed", actual);
    actual
}

pub fn sync_pin(app: &AppHandle, pinned: bool) {
    if let Some(menu) = app.try_state::<TrayMenu>() {
        let _ = menu.pin.set_checked(pinned);
    }
}

/// Average day change of the watchlist decides the icon colour.
pub fn icon_state_for(changes: &[f64]) -> IconState {
    if changes.is_empty() {
        return IconState::Neutral;
    }
    let avg = changes.iter().sum::<f64>() / changes.len() as f64;
    if avg > 0.005 {
        IconState::Up
    } else if avg < -0.005 {
        IconState::Down
    } else {
        IconState::Neutral
    }
}

/// Builds the tooltip, for example "AAPL +1.20%  SHOP.TO -0.45%  +3 more".
pub fn tooltip_for(entries: &[(String, f64)], limit: usize) -> String {
    const TITLE: &str = "Stock Checker";
    if entries.is_empty() {
        return format!("{TITLE}\nNo symbols yet");
    }
    let mut text = String::from(TITLE);
    for (i, (symbol, change)) in entries.iter().enumerate() {
        let line = format!("\n{symbol} {change:+.2}%");
        let remaining = entries.len() - i - 1;
        let more = if remaining > 0 { format!("\n+{remaining} more") } else { String::new() };
        // Keep room for the "+N more" line that would follow.
        let tail = format!("\n+{} more", entries.len() - i);
        if text.len() + line.len() + more.len() > limit {
            if text.len() + tail.len() <= limit {
                text.push_str(&tail);
            }
            return text;
        }
        text.push_str(&line);
    }
    text
}

pub fn update(app: &AppHandle, state: &AppState) {
    let snapshot = state.snapshot();
    let with_data: Vec<(String, f64)> = snapshot
        .rows
        .iter()
        .filter_map(|r| r.quote.as_ref().filter(|_| !r.stale).map(|q| (q.symbol.clone(), q.change_percent)))
        .collect();
    let changes: Vec<f64> = with_data.iter().map(|e| e.1).collect();
    let icon = if snapshot.stale { IconState::Neutral } else { icon_state_for(&changes) };
    let tooltip = if snapshot.rows.is_empty() {
        tooltip_for(&[], TOOLTIP_LIMIT)
    } else if with_data.is_empty() {
        "Stock Checker\nNo data available".to_string()
    } else {
        tooltip_for(&with_data, TOOLTIP_LIMIT)
    };

    let Some(tray) = app.tray_by_id(TRAY_ID) else { return };
    let _ = tray.set_tooltip(Some(tooltip));
    let size = icon_size(app);
    if let Some(menu) = app.try_state::<TrayMenu>() {
        let mut current = lock(&menu.icon_state);
        if *current != Some((icon, size)) {
            if let Ok(image) = Image::from_bytes(icon_bytes(icon, size)) {
                let _ = tray.set_icon(Some(image));
                *current = Some((icon, size));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn icon_follows_average_change() {
        assert_eq!(icon_state_for(&[]), IconState::Neutral);
        assert_eq!(icon_state_for(&[1.0, -0.5]), IconState::Up);
        assert_eq!(icon_state_for(&[-1.0, 0.5]), IconState::Down);
        assert_eq!(icon_state_for(&[0.0]), IconState::Neutral);
    }

    #[test]
    fn tooltip_fits_windows_limit() {
        let entries: Vec<(String, f64)> = (0..30).map(|i| (format!("SYM{i}.TO"), i as f64 / 10.0 - 1.0)).collect();
        let text = tooltip_for(&entries, TOOLTIP_LIMIT);
        assert!(text.len() <= TOOLTIP_LIMIT, "{} chars", text.len());
        assert!(text.ends_with("more"));
        assert!(text.contains("SYM0.TO -1.00%"));
    }

    #[test]
    fn short_tooltip_lists_everything() {
        let entries = vec![("AAPL".to_string(), 1.234), ("BTC-USD".to_string(), -0.5)];
        assert_eq!(tooltip_for(&entries, TOOLTIP_LIMIT), "Stock Checker\nAAPL +1.23%\nBTC-USD -0.50%");
        assert_eq!(tooltip_for(&[], TOOLTIP_LIMIT), "Stock Checker\nNo symbols yet");
    }
}
