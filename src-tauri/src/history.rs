//! A log of finished pomodoros, for stats. Stored as JSON lines (one entry per
//! line) in history.jsonl, so recording one is a cheap append.

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::PathBuf,
};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const HISTORY_FILE: &str = "history.jsonl";

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    /// Unique per pomodoro (missing in entries from before it was added).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<DateTime<Utc>>,
    pub completed_at: DateTime<Utc>,
    /// Focused time, overtime included.
    pub duration_ms: i64,
    /// How much of it was overtime.
    #[serde(default)]
    pub overtime_ms: i64,
    pub task_id: Option<i64>,
    pub task_name: Option<String>,
}

fn history_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    fs::create_dir_all(&dir).ok()?;
    Some(dir.join(HISTORY_FILE))
}

pub fn record(app: &AppHandle, entry: &HistoryEntry) {
    let Some(path) = history_path(app) else {
        return;
    };
    let Ok(line) = serde_json::to_string(entry) else {
        return;
    };
    let result = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .and_then(|mut file| writeln!(file, "{line}"));
    if let Err(e) = result {
        eprintln!("Could not record pomodoro history: {e}");
    }
}

/// All recorded pomodoros, oldest first. Unreadable lines are skipped.
#[tauri::command]
pub fn get_history(app: AppHandle) -> Vec<HistoryEntry> {
    history_path(&app)
        .and_then(|p| fs::read_to_string(p).ok())
        .map(|text| {
            text.lines()
                .filter_map(|line| serde_json::from_str(line).ok())
                .collect()
        })
        .unwrap_or_default()
}
