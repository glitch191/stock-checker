//! The popup window: placement in the corner, popup and pinned modes,
//! size that follows the content.

use crate::position::{self, Rect};
use crate::state::{lock, AppState};
use crate::tray;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewWindow, WindowEvent};

const LABEL: &str = "main";
const MARGIN: f64 = 12.0;
/// A click on the tray icon first makes the popup lose focus (which hides it);
/// that same click must not reopen it.
const REOPEN_GUARD: Duration = Duration::from_millis(300);

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(LABEL)
}

/// Monitor and work area (physical pixels) of the screen holding the taskbar.
fn screen(app: &AppHandle) -> Option<(Rect, Rect, f64)> {
    let monitor = app.primary_monitor().ok().flatten()?;
    let pos = monitor.position();
    let size = monitor.size();
    let work = monitor.work_area();
    Some((
        Rect { x: pos.x, y: pos.y, w: size.width as i32, h: size.height as i32 },
        Rect { x: work.position.x, y: work.position.y, w: work.size.width as i32, h: work.size.height as i32 },
        monitor.scale_factor(),
    ))
}

pub fn reposition(app: &AppHandle) {
    let Some(win) = main_window(app) else { return };
    let Some((monitor, work, scale)) = screen(app) else { return };
    let (Ok(outer_pos), Ok(inner_pos), Ok(inner)) = (win.outer_position(), win.inner_position(), win.inner_size()) else {
        return;
    };
    // The window shadow adds an invisible border: place the visible area, then
    // offset by that border so the margin is the one intended.
    let (left, top) = (inner_pos.x - outer_pos.x, inner_pos.y - outer_pos.y);
    let (vx, vy) = position::window_position(monitor, work, inner.width as i32, inner.height as i32, (MARGIN * scale).round() as i32);
    let (x, y) = (vx - left, vy - top);
    if outer_pos.x != x || outer_pos.y != y {
        let _ = win.set_position(PhysicalPosition::new(x, y));
    }
}

/// Resizes the window to its content (CSS pixels), capped at 70 % of the work
/// area height, then keeps it anchored in the corner. Returns the applied height.
pub fn fit(app: &AppHandle, width: f64, height: f64) -> f64 {
    let Some(win) = main_window(app) else { return height };
    let max = screen(app)
        .map(|(_, work, scale)| position::max_height(work) as f64 / scale)
        .unwrap_or(height);
    let applied = height.min(max).max(80.0);
    let target = LogicalSize::new(width.max(200.0), applied);
    let current = win.inner_size().ok().map(|s| s.to_logical::<f64>(win.scale_factor().unwrap_or(1.0)));
    let unchanged = current.map(|c| (c.width - target.width).abs() < 0.5 && (c.height - target.height).abs() < 0.5).unwrap_or(false);
    if !unchanged {
        let _ = win.set_size(target);
    }
    reposition(app);
    applied
}

pub fn show(app: &AppHandle, focus: bool) {
    let state = app.state::<Arc<AppState>>();
    {
        let mut flags = lock(&state.window);
        if !flags.ready {
            // The interface applies zoom and content size first, then shows itself.
            flags.show_when_ready = true;
            return;
        }
        flags.visible = true;
        flags.had_focus = false;
    }
    let Some(win) = main_window(app) else { return };
    reposition(app);
    let _ = win.show();
    if focus {
        let _ = win.set_focus();
    }
    let _ = app.emit("window-shown", ());
}

pub fn hide(app: &AppHandle) {
    let state = app.state::<Arc<AppState>>();
    {
        let mut flags = lock(&state.window);
        if !flags.visible {
            return;
        }
        flags.visible = false;
        flags.last_hidden = Some(Instant::now());
    }
    if let Some(win) = main_window(app) {
        let _ = win.hide();
    }
    // The interface goes back to the watchlist while hidden.
    let _ = app.emit("window-hidden", ());
}

pub fn toggle(app: &AppHandle) {
    let state = app.state::<Arc<AppState>>();
    let visible = lock(&state.window).visible;
    if visible {
        hide(app);
    } else {
        show(app, true);
    }
}

pub fn toggle_from_tray(app: &AppHandle) {
    let state = app.state::<Arc<AppState>>();
    let (visible, recently_hidden) = {
        let flags = lock(&state.window);
        (flags.visible, flags.last_hidden.map(|t| t.elapsed() < REOPEN_GUARD).unwrap_or(false))
    };
    if visible {
        hide(app);
    } else if !recently_hidden {
        show(app, true);
    }
}

pub fn set_pinned(app: &AppHandle, state: &AppState, pinned: bool) {
    lock(&state.settings).pinned = pinned;
    state.save_settings();
    if let Some(win) = main_window(app) {
        let _ = win.set_always_on_top(pinned);
    }
    tray::sync_pin(app, pinned);
    let _ = app.emit("pinned-changed", pinned);
}

/// Called once the interface has applied its zoom and size.
pub fn frontend_ready(app: &AppHandle) {
    let state = app.state::<Arc<AppState>>();
    let show_now = {
        let mut flags = lock(&state.window);
        flags.ready = true;
        std::mem::take(&mut flags.show_when_ready)
    };
    if show_now {
        show(app, true);
    }
}

pub fn setup(app: &AppHandle, state: &Arc<AppState>) {
    let Some(win) = main_window(app) else { return };
    let _ = win.set_always_on_top(lock(&state.settings).pinned);
    let handle = app.clone();
    win.on_window_event(move |event| match event {
        WindowEvent::Focused(true) => {
            lock(&handle.state::<Arc<AppState>>().window).had_focus = true;
        }
        WindowEvent::Focused(false) => {
            let state = handle.state::<Arc<AppState>>();
            let pinned = lock(&state.settings).pinned;
            let had_focus = lock(&state.window).had_focus;
            if !pinned && had_focus {
                hide(&handle);
            }
        }
        WindowEvent::ScaleFactorChanged { .. } => reposition(&handle),
        WindowEvent::CloseRequested { api, .. } => {
            // Closing the popup only hides it; Quit is in the tray menu.
            api.prevent_close();
            hide(&handle);
        }
        _ => {}
    });
}
