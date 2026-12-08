mod alerts;
mod autostart;
mod commands;
mod poller;
mod position;
mod provider;
mod settings;
mod state;
mod tray;
mod window;

use provider::{demo::DemoProvider, yahoo::YahooProvider, Provider};
use state::AppState;
use std::sync::Arc;
use tauri::Manager;

const AUTOSTART_ARG: &str = "--autostart";

fn demo_requested() -> bool {
    std::env::args().any(|a| a == "--demo")
        || std::env::var("DEMO").map(|v| v == "1" || v.eq_ignore_ascii_case("true")).unwrap_or(false)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let started_by_autostart = std::env::args().any(|a| a == AUTOSTART_ARG);

    let builder = tauri::Builder::default();
    // Must be registered first: a second launch only opens the existing window.
    // Development builds skip it, so a forgotten one can never stop the
    // installed app from starting.
    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        window::show(app, true);
    }));
    builder
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_ARG]),
        ))
        .setup(move |app| {
            let provider = if demo_requested() {
                Provider::Demo(DemoProvider::new())
            } else {
                Provider::Yahoo(YahooProvider::new().map_err(|e| e.to_string())?)
            };
            let config_dir = app.path().app_config_dir()?;
            // Development builds keep their own settings next to the installed app's.
            let settings_file = if cfg!(debug_assertions) { "settings-dev.json" } else { "settings.json" };
            let state = Arc::new(AppState::new(provider, config_dir.join(settings_file), !started_by_autostart));
            app.manage(state.clone());

            let handle = app.handle().clone();
            window::setup(&handle, &state);
            autostart::repair(&handle);
            tray::create(&handle, &state)?;
            tauri::async_runtime::spawn(poller::run(handle, state));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_snapshot,
            commands::search,
            commands::get_history,
            commands::add_symbol,
            commands::remove_symbol,
            commands::move_symbol,
            commands::set_alerts,
            commands::set_holding,
            commands::update_settings,
            commands::get_autostart,
            commands::set_autostart,
            commands::refresh_now,
            commands::hide_window,
            commands::fit_window,
            commands::frontend_ready,
            commands::dismiss_warning,
            commands::get_diagnostics,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the application");
}
