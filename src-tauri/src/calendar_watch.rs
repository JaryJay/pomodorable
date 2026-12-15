//! Polls Google Calendar: turns events that start soon into pomodoro tasks, and
//! syncs renames and deletions of those events to their tasks (calendar -> app only).
//!
//! Changes are queued here and pulled by the frontend (`take_calendar_changes`), so
//! none are lost while the window is hidden or the webview is still loading.

use std::{collections::HashMap, fs, path::PathBuf, sync::Mutex, time::Duration};

use chrono::{DateTime, Utc};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::google;

/// How long before an event starts to create its task and notify.
const LEAD_TIME: chrono::Duration = chrono::Duration::minutes(5);
const POLL_INTERVAL: Duration = Duration::from_secs(60);
const SEEN_FILE: &str = "calendar_seen.json";

/// A change for the frontend to apply to its task list.
#[derive(Serialize, Clone)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum CalendarChange {
    /// An event starts soon: create a task for it.
    Created {
        event_id: String,
        name: String,
        start: DateTime<Utc>,
        end: DateTime<Utc>,
        url: Option<String>,
    },
    /// A linked event was renamed in Google Calendar.
    Renamed { event_id: String, name: String },
    /// A linked event was deleted or cancelled in Google Calendar.
    Deleted { event_id: String },
}

#[derive(Default)]
pub struct CalendarQueue {
    pending: Mutex<Vec<CalendarChange>>,
    /// Event IDs that have a task, mapped to the event name the task last got.
    /// Set by the frontend whenever it saves its tasks.
    linked: Mutex<HashMap<String, String>>,
}

impl CalendarQueue {
    pub fn take(&self) -> Vec<CalendarChange> {
        std::mem::take(&mut *self.pending.lock().unwrap())
    }

    pub fn set_linked(&self, linked: HashMap<String, String>) {
        *self.linked.lock().unwrap() = linked;
    }

    fn push(&self, changes: impl IntoIterator<Item = CalendarChange>) {
        self.pending.lock().unwrap().extend(changes);
    }
}

/// Key for an event occurrence: rescheduling an event makes it fire again.
fn seen_key(id: &str, start: &DateTime<Utc>) -> String {
    format!("{id}@{}", start.to_rfc3339())
}

fn seen_path(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join(SEEN_FILE))
}

/// Seen event occurrences, mapped to their start time.
fn load_seen(app: &AppHandle) -> HashMap<String, DateTime<Utc>> {
    seen_path(app)
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_seen(app: &AppHandle, seen: &HashMap<String, DateTime<Utc>>) {
    if let (Some(path), Ok(json)) = (seen_path(app), serde_json::to_string(seen)) {
        let _ = fs::write(path, json);
    }
}

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut seen = load_seen(&app);
        let mut interval = tokio::time::interval(POLL_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            interval.tick().await;
            if let Err(e) = poll(&app, &mut seen).await {
                eprintln!("Google Calendar poll failed: {e}");
            }
        }
    });
}

async fn poll(app: &AppHandle, seen: &mut HashMap<String, DateTime<Utc>>) -> Result<(), String> {
    let now = Utc::now();
    let Some(events) = google::events_starting_between(app, now, now + LEAD_TIME).await? else {
        return Ok(()); // not connected
    };

    let mut changes = create_tasks_for_upcoming(app, events, now, seen);
    changes.extend(sync_linked_events(app).await);

    if !changes.is_empty() {
        app.state::<CalendarQueue>().push(changes);
        let _ = app.emit("calendar-tasks-pending", ());
    }
    Ok(())
}

fn create_tasks_for_upcoming(
    app: &AppHandle,
    events: Vec<google::CalendarEvent>,
    now: DateTime<Utc>,
    seen: &mut HashMap<String, DateTime<Utc>>,
) -> Vec<CalendarChange> {
    let mut new_tasks = Vec::new();
    for event in events {
        let key = seen_key(&event.id, &event.start);
        if seen.contains_key(&key) {
            continue;
        }
        seen.insert(key, event.start);

        let minutes = (event.start - now).num_minutes().max(0);
        let when = match minutes {
            0 => "now".to_string(),
            1 => "in 1 minute".to_string(),
            m => format!("in {m} minutes"),
        };
        let _ = app
            .notification()
            .builder()
            .title(format!("{} starts {when}", event.summary))
            .body("Added it to your Pomodorable tasks.")
            .show();

        new_tasks.push(CalendarChange::Created {
            event_id: event.id,
            name: event.summary,
            start: event.start,
            end: event.end,
            url: event.url,
        });
    }

    if !new_tasks.is_empty() {
        // Forget occurrences that started over a day ago.
        seen.retain(|_, start| *start > now - chrono::Duration::days(1));
        save_seen(app, seen);
    }
    new_tasks
}

/// Checks every event that has a task, and reports renames and deletions.
async fn sync_linked_events(app: &AppHandle) -> Vec<CalendarChange> {
    let linked = app.state::<CalendarQueue>().linked.lock().unwrap().clone();
    let mut changes = Vec::new();

    for (event_id, known_name) in linked {
        let lookup = match google::get_event(app, &event_id).await {
            Ok(Some(lookup)) => lookup,
            Ok(None) => break, // disconnected: leave every task alone
            Err(e) => {
                eprintln!("Could not check calendar event {event_id}: {e}");
                continue;
            }
        };

        let queue = app.state::<CalendarQueue>();
        match lookup {
            google::EventLookup::Gone
            | google::EventLookup::Found {
                cancelled: true, ..
            } => {
                queue.linked.lock().unwrap().remove(&event_id);
                changes.push(CalendarChange::Deleted { event_id });
            }
            google::EventLookup::Found { summary, .. } if summary != known_name => {
                queue
                    .linked
                    .lock()
                    .unwrap()
                    .insert(event_id.clone(), summary.clone());
                changes.push(CalendarChange::Renamed {
                    event_id,
                    name: summary,
                });
            }
            google::EventLookup::Found { .. } => {}
        }
    }
    changes
}
