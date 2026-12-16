// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    fs::{self, File},
    io::Write,
    path::PathBuf,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WindowEvent,
};

mod calendar_watch;
mod discord;
mod google;
mod history;
mod rewards;
mod rich_text;
mod timer;
mod updates;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init());
    // Windows draws our own title bar (see TitleBar.svelte). This puts an invisible
    // native window over its maximize button so hovering it shows the Windows 11
    // Snap Layouts flyout, which a webview can't trigger by itself.
    #[cfg(windows)]
    let builder = builder.plugin(
        tauri_plugin_snap_layout::init()
            .button_id("titlebar-maximize")
            .build(),
    );
    builder
        .manage(google::GoogleState::default())
        .manage(calendar_watch::CalendarQueue::default())
        .manage(updates::UpdateCache::default())
        .invoke_handler(tauri::generate_handler![
            load_tasks,
            save_data,
            update_savefile_path,
            google_status,
            google_connect,
            google_disconnect,
            account_google_id_token,
            take_calendar_changes,
            history::get_history,
            history::history_merge,
            history::history_clear,
            rewards::set_purchases,
            rewards::get_purchases,
            timer::timer_get_synced,
            timer::timer_apply_synced,
            rewards::get_wallet,
            rewards::buy_item,
            timer::timer_get,
            updates::check_for_update,
            updates::open_update,
            timer::timer_get_config,
            timer::timer_toggle,
            timer::timer_set_phase,
            timer::timer_skip,
            timer::preview_notification_sound,
            timer::list_notification_sounds,
            timer::timer_configure,
            timer::timer_set_current_task,
            open_calendar_event,
            set_linked_calendar_events
        ])
        .setup(|app| {
            app.manage(discord::Discord::start());
            timer::install_sounds(app.handle());
            app.manage(timer::Timer::load(app.handle()));
            timer::start(app.handle().clone());
            setup_tray(app)?;
            calendar_watch::start(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window hides it to the tray so calendar reminders keep working.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // macOS: clicking the Dock icon brings the hidden window back.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_main_window(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });

    Ok(())
}

/// Resolves the save file location from `savefilepath.txt`, falling back to the
/// default when that file is missing or empty.
fn resolve_save_path(app_handle: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut path = app_handle.path().app_config_dir().unwrap_or_default();
    fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    path.push("savefilepath.txt");

    let save_path_string = fs::read_to_string(&path).unwrap_or_default();
    let save_path_string = save_path_string.trim();
    if save_path_string.is_empty() {
        let default = default_savepath(app_handle);
        fs::write(&path, default.to_string_lossy().as_bytes())
            .map_err(|_| "Could not write to savefilepath.txt.".to_string())?;
        Ok(default)
    } else {
        Ok(PathBuf::from(save_path_string))
    }
}

#[tauri::command]
fn load_tasks(app_handle: tauri::AppHandle) -> Result<String, String> {
    let save_path = resolve_save_path(&app_handle)?;
    // If the save.md does not exist, create it
    if !save_path.exists() {
        if let Some(parent) = save_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::write(&save_path, b"[]").map_err(|e| e.to_string())?;
    }
    fs::read_to_string(save_path).map_err(|e| e.to_string())
}

/// Saves the tasks file. It's written beside the old one and then moved into
/// place, so a crash mid-save leaves the old file whole, never half a file.
#[tauri::command]
fn save_data(app_handle: tauri::AppHandle, data: String) -> Result<(), String> {
    let save_path = resolve_save_path(&app_handle)?;
    let mut temp = save_path.clone().into_os_string();
    temp.push(".saving");
    fs::write(&temp, data)
        .and_then(|_| fs::rename(&temp, &save_path))
        .map_err(|_| "Could not write to savefile!".to_string())
}

#[tauri::command]
fn update_savefile_path(app_handle: tauri::AppHandle, new_path: String) -> Result<(), String> {
    let mut path = app_handle
        .path()
        .app_config_dir()
        .unwrap_or_default();
    path.push("savefile.txt");
    let mut file = match File::create(&path) {
        Ok(s) => s,
        Err(_) => return Err("Could not create file".into()),
    };
    match file.write_all(new_path.as_bytes()) {
        Ok(_) => (),
        Err(_) => return Err("Could not write to file".into()),
    };
    Ok(())
}

fn default_savepath(app_handle: &tauri::AppHandle) -> PathBuf {
    let mut path = app_handle.path().app_data_dir().unwrap();
    path.push("save.md");
    path
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Show Pomodorable", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Pomodorable", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;

    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Pomodorable")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

#[tauri::command]
fn google_status(app_handle: AppHandle) -> google::GoogleStatus {
    google::status(&app_handle)
}

#[tauri::command]
async fn google_connect(app_handle: AppHandle) -> Result<(), String> {
    google::connect(&app_handle).await
}

/// Signs in with Google for a Pomodorable account; returns the ID token to trade
/// for an account session (see src/lib/sync/account.svelte.ts).
#[tauri::command]
async fn account_google_id_token(app_handle: AppHandle) -> Result<String, String> {
    google::sign_in_id_token(&app_handle).await
}

#[tauri::command]
async fn google_disconnect(app_handle: AppHandle) -> Result<(), String> {
    google::disconnect(&app_handle).await
}

#[tauri::command]
fn take_calendar_changes(
    queue: tauri::State<'_, calendar_watch::CalendarQueue>,
) -> Vec<calendar_watch::CalendarChange> {
    queue.take()
}

/// Opens a calendar event in Google Calendar and returns the link it opened.
/// Without a stored link, the event is looked up by ID. Only Google Calendar URLs
/// are opened; if the event can't be found, Google Calendar itself opens.
#[tauri::command]
async fn open_calendar_event(
    app_handle: AppHandle,
    event_id: String,
    url: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_opener::OpenerExt;
    const FALLBACK: &str = "https://calendar.google.com/";

    fn google_calendar_url(u: Option<String>) -> Option<String> {
        let parsed = url::Url::parse(u.as_deref()?).ok()?;
        (parsed.scheme() == "https"
            && matches!(parsed.host_str(), Some("www.google.com" | "calendar.google.com")))
        .then(|| parsed.into())
    }

    let mut event_url = google_calendar_url(url);
    if event_url.is_none() {
        if let Ok(Some(google::EventLookup::Found { url, .. })) =
            google::get_event(&app_handle, &event_id).await
        {
            event_url = google_calendar_url(url);
        }
    }

    app_handle
        .opener()
        .open_url(event_url.as_deref().unwrap_or(FALLBACK), None::<&str>)
        .map_err(|e| e.to_string())?;
    Ok(event_url)
}

/// The frontend reports which events have tasks (event ID -> last synced event name).
#[tauri::command]
fn set_linked_calendar_events(
    queue: tauri::State<'_, calendar_watch::CalendarQueue>,
    events: std::collections::HashMap<String, String>,
) {
    queue.set_linked(events);
}
