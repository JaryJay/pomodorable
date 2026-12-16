//! A log of finished pomodoros, for stats and XP. Stored as JSON lines (one
//! entry per line) in each profile's history.jsonl (see profile.rs), so
//! recording one is a cheap append.

use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::Mutex,
};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::profile;

pub const HISTORY_FILE: &str = "history.jsonl";

/// Held while changing the file. The timer (finishing a pomodoro) and sync
/// (merging other devices') both add entries, each after checking which are
/// new: without it, both could add the same one.
pub static WRITING: Mutex<()> = Mutex::new(());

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

fn history_path(app: &AppHandle, profile: Option<&str>) -> Result<PathBuf, String> {
    Ok(profile::dir(app, profile)?.join(HISTORY_FILE))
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

/// Records a pomodoro this device finished, in the profile in use. Ok(false)
/// if it was already recorded, e.g. another device finished the same synced
/// pomodoro first.
pub fn record(app: &AppHandle, entry: &HistoryEntry) -> Result<bool, String> {
    let path = history_path(app, None)?;
    let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    if read(&path).iter().any(|e| e.sync_id() == entry.sync_id()) {
        return Ok(false);
    }
    let line = serde_json::to_string(entry).map_err(|e| e.to_string())?;
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .and_then(|mut file| writeln!(file, "{line}"))
        .map_err(|e| format!("Could not record pomodoro history: {e}"))?;
    Ok(true)
}

/// Takes pomodoros from the account: adds new ones, and replaces ones whose
/// copy here differs (the server keeps the first copy of each, and every
/// device follows it). Returns how many changed, and if that's the profile in
/// use tells the app ("history-changed") so stats and XP update.
#[tauri::command]
pub fn history_merge(app: AppHandle, profile: String, entries: Vec<HistoryEntry>) -> Result<usize, String> {
    let path = history_path(&app, Some(&profile))?;
    let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let mut history = read(&path);
    let index: HashMap<String, usize> = history.iter().enumerate().map(|(i, e)| (e.sync_id(), i)).collect();
    let mut changed = 0;
    for mut entry in entries {
        entry.id = Some(entry.sync_id());
        match index.get(&entry.sync_id()) {
            Some(&i) if same(&history[i], &entry) => {}
            Some(&i) => {
                history[i] = entry;
                changed += 1;
            }
            None => {
                history.push(entry);
                changed += 1;
            }
        }
    }
    if changed > 0 {
        let text: String = history
            .iter()
            .filter_map(|e| serde_json::to_string(e).ok())
            .map(|line| line + "\n")
            .collect();
        profile::write_atomic(&path, text.as_bytes())?;
        if profile == profile::current() {
            let _ = app.emit("history-changed", changed);
        }
    }
    Ok(changed)
}

fn same(a: &HistoryEntry, b: &HistoryEntry) -> bool {
    serde_json::to_value(a).ok() == serde_json::to_value(b).ok()
}

fn read(path: &PathBuf) -> Vec<HistoryEntry> {
    fs::read_to_string(path)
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

/// A profile's recorded pomodoros (the one in use if none is named), oldest
/// first. Unreadable lines are skipped.
#[tauri::command]
pub fn get_history(app: AppHandle, profile: Option<String>) -> Vec<HistoryEntry> {
    history_path(&app, profile.as_deref()).map(|p| read(&p)).unwrap_or_default()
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
