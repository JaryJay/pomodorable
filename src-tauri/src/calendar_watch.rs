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
        /// The event's description as plain text, for the task's notes.
        notes: String,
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
    let Some(events) = google::current_and_upcoming_events(app, now, now + LEAD_TIME).await? else {
        return Ok(()); // not connected
    };

    let mut changes = create_tasks_for_events(app, events, now, seen);
    changes.extend(sync_linked_events(app).await);

    if !changes.is_empty() {
        app.state::<CalendarQueue>().push(changes);
        let _ = app.emit("calendar-tasks-pending", ());
    }
    Ok(())
}

/// Turns events not seen before into tasks, with a notification for each.
/// `seen` maps each occurrence's key to when it ends.
fn create_tasks_for_events(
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
        seen.insert(key, event.end.max(event.start));

        let _ = app
            .notification()
            .builder()
            .title(notification_title(&event.summary, event.start, now))
            .body("Added it to your Pomodorable tasks.")
            .show();

        new_tasks.push(CalendarChange::Created {
            event_id: event.id,
            name: event.summary,
            notes: event.notes,
            start: event.start,
            end: event.end,
            url: event.url,
        });
    }

    if !new_tasks.is_empty() {
        // Forget occurrences that ended over a day ago. (Older entries hold the
        // start instead, which only makes them go sooner.)
        seen.retain(|_, end| *end > now - chrono::Duration::days(1));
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

fn notification_title(summary: &str, start: DateTime<Utc>, now: DateTime<Utc>) -> String {
    if start <= now {
        return format!("{summary} is underway");
    }
    // Round up, so an event 4m30s away says "in 5 minutes", not "now".
    let minutes = ((start - now).num_seconds() + 59) / 60;
    match minutes {
        1 => format!("{summary} starts in 1 minute"),
        m => format!("{summary} starts in {m} minutes"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::google::is_current_or_upcoming;

    fn at(minutes: i64) -> DateTime<Utc> {
        DateTime::from_timestamp(1_800_000_000 + minutes * 60, 0).unwrap()
    }

    #[test]
    fn picks_up_upcoming_and_underway_events() {
        let (now, until) = (at(0), at(5));
        let ok = |start, end| is_current_or_upcoming(at(start), at(end), now, until);
        assert!(ok(3, 30), "starts within the lead time");
        assert!(ok(-20, 10), "underway");
        assert!(ok(-1440, 60), "underway for a day");
        assert!(!ok(6, 30), "starts later");
        assert!(!ok(-30, 0), "just ended");
        assert!(!ok(-30, -10), "over");
        assert!(ok(2, 2), "no length, upcoming");
        assert!(!ok(-2, -2), "no length, past");
    }

    #[test]
    fn notification_says_when() {
        let now = at(0);
        assert_eq!(notification_title("Standup", at(-10), now), "Standup is underway");
        assert_eq!(notification_title("Standup", at(0), now), "Standup is underway");
        assert_eq!(notification_title("Standup", now + chrono::Duration::seconds(30), now), "Standup starts in 1 minute");
        assert_eq!(notification_title("Standup", now + chrono::Duration::seconds(270), now), "Standup starts in 5 minutes");
    }
}
