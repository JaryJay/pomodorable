//! Each account's data has its own folder on this device, and so does the
//! signed-out data: `profiles/local/` and `profiles/<user id>/`, each with the
//! task records, the pomodoro history and the purchases. Signing in or out
//! switches folders instead of moving data around, so one account's data can
//! never end up in another's.

use std::{
    fs,
    path::PathBuf,
    sync::Mutex,
};

use tauri::{AppHandle, Emitter, Manager};

pub const LOCAL: &str = "local";
const PROFILES_DIR: &str = "profiles";
const CURRENT_FILE: &str = "profile.txt";
pub const RECORDS_FILE: &str = "records.json";

/// The folder in use. Saved, so the timer finishing a pomodoro before the
/// app's window has loaded still records it in the right place.
static CURRENT: Mutex<String> = Mutex::new(String::new());

fn root(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_data_dir().ok()?.join(PROFILES_DIR))
}

/// A profile name is "local" or a user id: letters, digits and dashes only, so
/// it can't point outside the profiles folder.
fn valid(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

pub fn current() -> String {
    let name = CURRENT.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if name.is_empty() { LOCAL.to_string() } else { name }
}

/// A profile's folder (made if missing): the named one, or the current one.
pub fn dir(app: &AppHandle, name: Option<&str>) -> Result<PathBuf, String> {
    let name = name.map(str::to_string).unwrap_or_else(current);
    if !valid(&name) {
        return Err(format!("Not a profile: {name}"));
    }
    let dir = root(app).ok_or("No app data folder")?.join(name);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Writes a file whole or not at all: beside the old one, then moved into place.
pub fn write_atomic(path: &PathBuf, data: &[u8]) -> Result<(), String> {
    let mut temp = path.clone().into_os_string();
    temp.push(".saving");
    fs::write(&temp, data)
        .and_then(|_| fs::rename(&temp, path))
        .map_err(|e| format!("Could not save {}: {e}", path.display()))
}

/// On startup: picks up the saved profile. The first time, moves the history
/// and purchases from before profiles into one: the account the old task file
/// was synced with, else "local".
pub fn init(app: &AppHandle, legacy_user: Option<String>) {
    let (Some(root), Ok(data)) = (root(app), app.path().app_data_dir()) else {
        return;
    };
    let saved = fs::read_to_string(data.join(CURRENT_FILE)).ok();
    let name = match saved.map(|s| s.trim().to_string()).filter(|s| valid(s)) {
        Some(name) => name,
        None => {
            let name = legacy_user.filter(|u| valid(u)).unwrap_or_else(|| LOCAL.to_string());
            let dir = root.join(&name);
            if fs::create_dir_all(&dir).is_ok() {
                for file in [crate::history::HISTORY_FILE, crate::rewards::PURCHASES_FILE] {
                    let old = data.join(file);
                    if old.exists() && !dir.join(file).exists() {
                        let _ = fs::rename(&old, dir.join(file));
                    }
                }
                let _ = fs::write(data.join(CURRENT_FILE), &name);
            }
            name
        }
    };
    *CURRENT.lock().unwrap_or_else(|e| e.into_inner()) = name;
}

/// The profile in use: "local" or a user id.
#[tauri::command]
pub fn profile_get() -> String {
    current()
}

/// Switches to a profile, and tells the app ("profile-changed") to reload its
/// tasks, history and purchases.
#[tauri::command]
pub fn profile_set(app: AppHandle, name: String) -> Result<(), String> {
    dir(&app, Some(&name))?;
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::write(data.join(CURRENT_FILE), &name).map_err(|e| e.to_string())?;
    *CURRENT.lock().unwrap_or_else(|e| e.into_inner()) = name.clone();
    let _ = app.emit("profile-changed", &name);
    // Stats and the wallet show the new profile's.
    let _ = app.emit("history-changed", 0);
    let _ = app.emit("wallet-changed", &crate::rewards::get_wallet(app.clone()));
    Ok(())
}

/// Deletes a profile's data from this device (not the one in use).
#[tauri::command]
pub fn profile_remove(app: AppHandle, name: String) -> Result<(), String> {
    if name == current() {
        return Err("That profile is in use.".into());
    }
    let dir = dir(&app, Some(&name))?;
    let _writing = crate::history::WRITING.lock().unwrap_or_else(|e| e.into_inner());
    fs::remove_dir_all(dir).map_err(|e| e.to_string())
}

/// A profile's task records (the JSON the app saved), or null if none yet.
#[tauri::command]
pub fn load_records(app: AppHandle, profile: Option<String>) -> Result<Option<String>, String> {
    let path = dir(&app, profile.as_deref())?.join(RECORDS_FILE);
    if !path.exists() {
        return Ok(None);
    }
    fs::read_to_string(path).map(Some).map_err(|e| e.to_string())
}

/// Saves a profile's task records. The profile is named by the caller, so a
/// save started before switching profiles still lands where it belongs.
#[tauri::command]
pub fn save_records(app: AppHandle, profile: String, data: String) -> Result<(), String> {
    let path = dir(&app, Some(&profile))?.join(RECORDS_FILE);
    write_atomic(&path, data.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_names_stay_inside_the_profiles_folder() {
        assert!(valid("local"));
        assert!(valid("6f1c2a4e-1b2c-4d5e-8f90-123456789abc"));
        for bad in ["", "..", "../x", "a/b", "a\\b", "C:", &"x".repeat(65)] {
            assert!(!valid(bad), "{bad}");
        }
    }
}
