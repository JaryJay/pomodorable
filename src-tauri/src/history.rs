//! A log of finished pomodoros, for stats. Stored as JSON lines (one entry per
//! line) in history.jsonl, so recording one is a cheap append.

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::Mutex,
};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

const HISTORY_FILE: &str = "history.jsonl";

/// Held while changing the file. The timer (finishing a pomodoro) and sync
/// (merging other devices') both add entries, each after checking which are
/// new: without it, both could add the same one.
static WRITING: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Debug)]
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

impl HistoryEntry {
    /// The pomodoro's id. Entries from before ids existed get one from when they
    /// finished, the same on every device, so syncing never counts one twice.
    pub fn sync_id(&self) -> String {
        self.id
            .clone()
            .unwrap_or_else(|| format!("legacy-{}", self.completed_at.timestamp_millis()))
    }
}

/// Adds the entries not already recorded (by id). Returns how many were new,
/// or why they couldn't be written.
fn append_new(app: &AppHandle, entries: &[HistoryEntry]) -> Result<usize, String> {
    let path = history_path(app).ok_or("No place to keep history")?;
    let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let mut known: std::collections::HashSet<String> =
        get_history(app.clone()).iter().map(HistoryEntry::sync_id).collect();
    let lines: Vec<String> = entries
        .iter()
        .filter(|e| known.insert(e.sync_id()))
        .filter_map(|e| serde_json::to_string(e).ok())
        .collect();
    if lines.is_empty() {
        return Ok(0);
    }
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .and_then(|mut file| lines.iter().try_for_each(|line| writeln!(file, "{line}")))
        .map_err(|e| format!("Could not record pomodoro history: {e}"))?;
    Ok(lines.len())
}

/// Records a pomodoro this device finished. Ok(false) if it was already
/// recorded, e.g. another device finished the same synced pomodoro first.
pub fn record(app: &AppHandle, entry: &HistoryEntry) -> Result<bool, String> {
    append_new(app, std::slice::from_ref(entry)).map(|added| added == 1)
}

/// Adds pomodoros finished on other devices. Returns how many were new, and
/// tells the frontend ("history-changed") so stats and XP update.
#[tauri::command]
pub fn history_merge(app: AppHandle, entries: Vec<HistoryEntry>) -> Result<usize, String> {
    let added = append_new(&app, &entries)?;
    if added > 0 {
        let _ = app.emit("history-changed", added);
    }
    Ok(added)
}

/// Forgets every recorded pomodoro. Signing out does this: the pomodoros belong
/// to the account, and come back with it.
#[tauri::command]
pub fn history_clear(app: AppHandle) -> Result<(), String> {
    let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(path) = history_path(&app).filter(|p| p.exists()) {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    let _ = app.emit("history-changed", 0);
    Ok(())
}

/// All recorded pomodoros, oldest first. Unreadable lines are skipped.
#[tauri::command]
pub fn get_history(app: AppHandle) -> Vec<HistoryEntry> {
    history_path(&app)
        .and_then(|p| fs::read_to_string(p).ok())
        .map(|text| {
            text.lines()
                .filter_map(|line| serde_json::from_str::<HistoryEntry>(line).ok())
                .map(|mut entry| {
                    entry.id = Some(entry.sync_id());
                    entry
                })
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_entries_get_the_same_id_on_every_device() {
        let line = r#"{"completedAt":"2026-12-01T10:00:00Z","durationMs":1500000,"taskId":null,"taskName":null}"#;
        let entry: HistoryEntry = serde_json::from_str(line).unwrap();
        assert_eq!(entry.sync_id(), "legacy-1796119200000");
        let with_id = HistoryEntry { id: Some("abc".into()), ..entry };
        assert_eq!(with_id.sync_id(), "abc");
    }
}
