//! The Windows startup entry ("Start with Windows").
//!
//! It belongs to the installed app: development builds never write it, and at
//! launch the installed app repairs an entry left pointing to a build folder
//! (`target\debug`, `target\release`) or to a file that no longer exists.

use std::path::Path;
use tauri::AppHandle;
use tauri_plugin_autostart::ManagerExt;

/// Development builds share the app name, so they must leave the entry alone.
pub const AVAILABLE: bool = !cfg!(debug_assertions);

/// Executable path of a startup command such as `"C:\x\app.exe" --autostart`.
pub fn registered_exe(command: &str) -> Option<&str> {
    let command = command.trim();
    let exe = match command.strip_prefix('"') {
        Some(rest) => rest.split('"').next()?,
        None => command.split_whitespace().next()?,
    };
    (!exe.is_empty()).then_some(exe)
}

/// Whether a path is inside a Cargo build folder (`...\target\debug\...` or `...\target\release\...`).
pub fn in_build_folder(path: &Path) -> bool {
    let parts: Vec<String> = path.components().map(|c| c.as_os_str().to_string_lossy().to_lowercase()).collect();
    parts.windows(2).any(|w| w[0] == "target" && (w[1] == "debug" || w[1] == "release"))
}

/// Whether the registered command should be rewritten to `current`.
pub fn needs_repair(command: &str, current: &Path, exists: impl Fn(&Path) -> bool) -> bool {
    let Some(exe) = registered_exe(command) else { return false };
    let registered = Path::new(exe);
    if in_build_folder(current) {
        return false;
    }
    if registered.to_string_lossy().eq_ignore_ascii_case(&current.to_string_lossy()) {
        return false;
    }
    in_build_folder(registered) || !exists(registered)
}

/// Rewrites a stale startup entry to this executable. Only when the entry is
/// enabled: an entry turned off (here or in Task Manager) stays off.
pub fn repair(app: &AppHandle) {
    if !AVAILABLE {
        return;
    }
    let launcher = app.autolaunch();
    if !launcher.is_enabled().unwrap_or(false) {
        return;
    }
    let Some(command) = read_entry(&app.package_info().name) else { return };
    let Ok(current) = std::env::current_exe() else { return };
    if needs_repair(&command, &current, |p| p.exists()) {
        let _ = launcher.enable();
    }
}

#[cfg(windows)]
fn read_entry(name: &str) -> Option<String> {
    windows_registry::CURRENT_USER
        .open(r"Software\Microsoft\Windows\CurrentVersion\Run")
        .ok()?
        .get_string(name)
        .ok()
}

#[cfg(not(windows))]
fn read_entry(_name: &str) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const INSTALLED: &str = r"C:\Users\me\AppData\Local\Stock Checker\stock-checker.exe";
    const DEBUG: &str = r"C:\code\stock-checker\src-tauri\target\debug\stock-checker.exe";

    #[test]
    fn reads_the_executable_of_a_command() {
        assert_eq!(registered_exe(&format!("\"{INSTALLED}\" --autostart")), Some(INSTALLED));
        assert_eq!(registered_exe(r"C:\app.exe --autostart"), Some(r"C:\app.exe"));
        assert_eq!(registered_exe("  "), None);
        assert_eq!(registered_exe("\"\""), None);
    }

    #[test]
    fn spots_build_folders() {
        assert!(in_build_folder(Path::new(DEBUG)));
        assert!(in_build_folder(Path::new(r"C:\x\Target\Release\app.exe")));
        assert!(!in_build_folder(Path::new(INSTALLED)));
        assert!(!in_build_folder(Path::new(r"C:\target\app.exe")));
    }

    #[test]
    fn repairs_only_stale_entries() {
        let all_exist = |_: &Path| true;
        let none_exist = |_: &Path| false;
        let installed = Path::new(INSTALLED);
        // Entry left by a development build: repaired by the installed app.
        assert!(needs_repair(&format!("\"{DEBUG}\" --autostart"), installed, all_exist));
        // Entry already right, whatever the case.
        assert!(!needs_repair(&format!("\"{}\" --autostart", INSTALLED.to_uppercase()), installed, all_exist));
        // Entry of another existing copy (for example the portable exe): kept.
        assert!(!needs_repair(r#""D:\Tools\stock-checker.exe" --autostart"#, installed, all_exist));
        // Entry to a file that was removed: repaired.
        assert!(needs_repair(r#""D:\Old\stock-checker.exe" --autostart"#, installed, none_exist));
        // A development build never repairs anything.
        assert!(!needs_repair(r#""D:\Old\stock-checker.exe" --autostart"#, Path::new(DEBUG), none_exist));
    }
}
