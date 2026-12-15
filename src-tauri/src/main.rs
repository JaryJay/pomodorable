// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
use std::{
    fs::{self, File},
    io::Write,
    path::PathBuf,
    sync::Mutex,
};
use tauri::Manager;

// struct DiscordClientWrapper<'a> {
//     client: Mutex<&'a mut DiscordIpcClient>
// }

fn main() -> Result<(), Box<dyn std::error::Error>> {
    // let mut client = DiscordIpcClient::new("1224191406919258152")?;
    // client.connect()?;
    // client.set_activity(activity::Activity::new()
    //     .state("Focusing")
    //     .timestamps(activity::Timestamps::new()
    //         .end(1711943202))
    //     .details("Working on \"task name\"")
    //     .assets(activity::Assets::new()
    //         .large_image("image_0")
    //         .large_text("Some placeholder text"))
    // )?;
    // println!("Connected to Discord!");

    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            load_tasks,
            save_data,
            update_savefile_path
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");

    // client.close()?;
    // println!("Closing Discord connection...");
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

#[tauri::command]
fn save_data(app_handle: tauri::AppHandle, data: String) -> Result<(), String> {
    let save_path = resolve_save_path(&app_handle)?;
    fs::write(save_path, data).map_err(|_| "Could not write to savefile!".to_string())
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
