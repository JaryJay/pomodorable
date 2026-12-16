//! The pomodoro timer. It lives on the Rust side so it keeps accurate time while
//! the window is hidden (a hidden webview's timers can be throttled), and it is
//! saved to disk so a running pomodoro survives restarts.
//!
//! Time is kept as an end timestamp while running (and the remaining time while
//! paused), so a late tick never makes a phase run long.

use std::{fs, path::PathBuf, sync::Mutex, time::Duration};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

const STATE_FILE: &str = "timer_state.json";
const TICK: Duration = Duration::from_millis(500);

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Pomodoro,
    ShortBreak,
    LongBreak,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum AutoStart {
    Always,
    Breaks,
    Never,
}

/// Timer settings, pushed by the frontend whenever they change.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct TimerConfig {
    pub pomodoro_minutes: f64,
    pub short_break_minutes: f64,
    pub long_break_minutes: f64,
    /// A long break comes after every this many pomodoros.
    pub long_break_interval: u32,
    pub start_on_launch: bool,
    pub auto_start_next: AutoStart,
    /// Notification sound: the app's own sound, a system sound name (e.g. "Glass"), or "none".
    pub sound: String,
    /// How loud the sound plays: 1.0 is the sound's normal volume, above that louder.
    #[serde(default = "default_volume")]
    pub sound_volume: f64,
    /// Show the time left next to the menu bar icon.
    pub show_in_menu_bar: bool,
    /// Show the current pomodoro on Discord (Rich Presence).
    pub discord_presence: bool,
    /// When a pomodoro's time is up, keep counting (overtime) until "Take break".
    #[serde(default)]
    pub allow_overtime: bool,
    /// The most overtime a pomodoro can run before it ends by itself, as it
    /// would without overtime: the alarm plays, and the break starts only if
    /// auto-start says so. None: twice the pomodoro.
    #[serde(default)]
    pub max_overtime_minutes: Option<f64>,
}

fn default_volume() -> f64 {
    1.0
}

/// Loudest volume allowed: louder than this, sounds distort.
const MAX_VOLUME: f64 = 3.0;

impl Default for TimerConfig {
    fn default() -> Self {
        Self {
            pomodoro_minutes: 25.0,
            short_break_minutes: 6.5,
            long_break_minutes: 12.0,
            long_break_interval: 4,
            start_on_launch: false,
            auto_start_next: AutoStart::Breaks,
            sound: DEFAULT_SOUND.into(),
            sound_volume: default_volume(),
            show_in_menu_bar: true,
            discord_presence: false,
            allow_overtime: false,
            max_overtime_minutes: None,
        }
    }
}

/// Overtime can't be set longer than this: with the longest pomodoro, it stays
/// within a day, the most the account keeps for one pomodoro.
const MAX_OVERTIME_MINUTES: f64 = 20.0 * 60.0;

impl TimerConfig {
    /// The most overtime a pomodoro runs: the setting (twice the pomodoro if
    /// unset), from a minute up to MAX_OVERTIME_MINUTES.
    fn max_overtime_ms(&self) -> i64 {
        let minutes = self.max_overtime_minutes.unwrap_or(self.pomodoro_minutes * 2.0);
        (minutes.clamp(1.0, MAX_OVERTIME_MINUTES) * 60_000.0).round() as i64
    }

    fn duration_ms(&self, phase: Phase) -> i64 {
        let minutes = match phase {
            Phase::Pomodoro => self.pomodoro_minutes,
            Phase::ShortBreak => self.short_break_minutes,
            Phase::LongBreak => self.long_break_minutes,
        };
        (minutes.max(0.0) * 60_000.0).round() as i64
    }
}

/// The task pomodoros currently count toward.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CurrentTask {
    pub id: i64,
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct TimerState {
    phase: Phase,
    pomodoro_number: u32,
    /// Set while running: when the current phase ends.
    ends_at: Option<DateTime<Utc>>,
    /// Time left while paused.
    remaining_ms: i64,
    config: TimerConfig,
    current_task: Option<CurrentTask>,
    /// During a break: the task of the pomodoro before it.
    #[serde(default)]
    break_from: Option<CurrentTask>,
    /// When the current phase was first started (pauses don't change it).
    #[serde(default)]
    started_at: Option<DateTime<Utc>>,
    /// Whether this pomodoro's "time's up" was already announced (it's in overtime).
    #[serde(default)]
    overtime_notified: bool,
    /// The current pomodoro's id, made when it starts and shared with other
    /// devices through sync, so a pomodoro they both finish is counted once.
    #[serde(default)]
    pomodoro_id: Option<String>,
}

/// The part of the timer that's the same on all of a user's devices (synced
/// through the account; see src/lib/sync/timer.ts). Settings sync separately
/// and each device picks its own current task.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncedTimer {
    phase: Phase,
    pomodoro_number: u32,
    ends_at: Option<DateTime<Utc>>,
    remaining_ms: i64,
    started_at: Option<DateTime<Utc>>,
    overtime_notified: bool,
    pomodoro_id: Option<String>,
    break_from: Option<CurrentTask>,
}

impl TimerState {
    fn new(config: TimerConfig) -> Self {
        Self {
            phase: Phase::Pomodoro,
            pomodoro_number: 1,
            ends_at: None,
            remaining_ms: config.duration_ms(Phase::Pomodoro),
            config,
            current_task: None,
            break_from: None,
            started_at: None,
            overtime_notified: false,
            pomodoro_id: None,
        }
    }

    fn synced(&self) -> SyncedTimer {
        SyncedTimer {
            phase: self.phase,
            pomodoro_number: self.pomodoro_number,
            ends_at: self.ends_at,
            remaining_ms: self.remaining_ms,
            started_at: self.started_at,
            overtime_notified: self.overtime_notified,
            pomodoro_id: self.pomodoro_id.clone(),
            break_from: self.break_from.clone(),
        }
    }

    fn apply_synced(&mut self, s: SyncedTimer) {
        self.phase = s.phase;
        self.pomodoro_number = s.pomodoro_number;
        self.ends_at = s.ends_at;
        self.remaining_ms = s.remaining_ms;
        self.started_at = s.started_at;
        self.overtime_notified = s.overtime_notified;
        self.pomodoro_id = s.pomodoro_id;
        self.break_from = s.break_from;
    }

    /// The current pomodoro's id, made the first time it's needed.
    fn pomodoro_id(&mut self) -> String {
        self.pomodoro_id
            .get_or_insert_with(|| uuid::Uuid::new_v4().to_string())
            .clone()
    }

    fn running(&self) -> bool {
        self.ends_at.is_some()
    }

    /// Time left in the phase. Negative in overtime: how far past the end it is.
    fn remaining_ms(&self, now: DateTime<Utc>) -> i64 {
        let remaining = match self.ends_at {
            Some(end) => (end - now).num_milliseconds(),
            None => self.remaining_ms,
        };
        if self.overtime_allowed() {
            remaining
        } else {
            remaining.max(0)
        }
    }

    /// Whether this phase may run past its end: pomodoros, with the setting on.
    fn overtime_allowed(&self) -> bool {
        self.phase == Phase::Pomodoro && self.config.allow_overtime
    }

    /// How far past its end the pomodoro is (0 if it isn't), up to the most
    /// overtime allowed. Measured from the end itself, so turning the setting
    /// off mid-overtime still credits it.
    fn overtime_ms(&self, now: DateTime<Utc>) -> i64 {
        if self.phase != Phase::Pomodoro {
            return 0;
        }
        let past = match self.ends_at {
            Some(end) => (now - end).num_milliseconds().max(0),
            None => (-self.remaining_ms).max(0),
        };
        past.min(self.config.max_overtime_ms())
    }

    fn start(&mut self, now: DateTime<Utc>) {
        if self.ends_at.is_none() {
            self.ends_at = Some(now + chrono::Duration::milliseconds(self.remaining_ms));
            self.started_at.get_or_insert(now);
            if self.phase == Phase::Pomodoro {
                self.pomodoro_id();
            }
        }
    }

    fn pause(&mut self, now: DateTime<Utc>) {
        if self.ends_at.is_some() {
            self.remaining_ms = self.remaining_ms(now);
            self.ends_at = None;
        }
    }

    /// Switches to `phase` with a full duration, keeping the running/paused state.
    fn enter_phase(&mut self, phase: Phase, run: bool, now: DateTime<Utc>) {
        match (self.phase, phase) {
            (Phase::Pomodoro, Phase::ShortBreak | Phase::LongBreak) => {
                self.break_from = self.current_task.clone();
            }
            (_, Phase::Pomodoro) => self.break_from = None,
            _ => {} // switching between breaks keeps what you're on a break from
        }
        self.phase = phase;
        self.remaining_ms = self.config.duration_ms(phase);
        self.ends_at = run.then(|| now + chrono::Duration::milliseconds(self.remaining_ms));
        self.started_at = run.then_some(now);
        self.pomodoro_id = None;
        if phase == Phase::Pomodoro && run {
            self.pomodoro_id();
        }
        self.overtime_notified = false;
    }

    /// What the timer should do now that `now` has come: nothing, finish the
    /// phase, or announce that a pomodoro has gone into overtime.
    fn due(&self, now: DateTime<Utc>) -> Due {
        match self.ends_at {
            Some(end) if now >= end => {
                let over = (now - end).num_milliseconds();
                if !self.overtime_allowed() || over >= self.config.max_overtime_ms() {
                    // Without overtime, or at its limit: the pomodoro ends.
                    Due::Finish
                } else if !self.overtime_notified {
                    Due::StartOvertime
                } else {
                    Due::Nothing
                }
            }
            _ => Due::Nothing,
        }
    }

    fn next_phase(&self) -> Phase {
        match self.phase {
            Phase::Pomodoro if self.pomodoro_number % self.config.long_break_interval.max(1) == 0 => {
                Phase::LongBreak
            }
            Phase::Pomodoro => Phase::ShortBreak,
            _ => Phase::Pomodoro,
        }
    }

    fn auto_start(&self, phase: Phase) -> bool {
        match self.config.auto_start_next {
            AutoStart::Always => true,
            AutoStart::Breaks => phase != Phase::Pomodoro,
            AutoStart::Never => false,
        }
    }

    /// The menu bar text: "18:42" running, "Break 04:12" on a break, "⏸ 18:42" paused
    /// mid-phase, and nothing when idle at the start of a phase.
    fn menu_bar_title(&self, now: DateTime<Utc>) -> Option<String> {
        if !self.config.show_in_menu_bar {
            return None;
        }
        self.countdown(now)
    }

    /// The window title: "18:42 · Write report – Pomodorable" while focusing,
    /// "Break 04:12 – Pomodorable" on a break, and the task alone when idle.
    fn window_title(&self, now: DateTime<Utc>) -> String {
        let task = (self.phase == Phase::Pomodoro)
            .then(|| self.current_task.as_ref().map(|t| t.name.as_str()))
            .flatten();
        let parts: Vec<String> = self.countdown(now).into_iter().chain(task.map(str::to_string)).collect();
        if parts.is_empty() {
            "Pomodorable".to_string()
        } else {
            format!("{} – Pomodorable", parts.join(" · "))
        }
    }

    /// The time left, after "⏸ " when paused and "Break " on a break; nothing when
    /// idle at the start of a phase.
    fn countdown(&self, now: DateTime<Utc>) -> Option<String> {
        let remaining = self.remaining_ms(now);
        if !self.running() && remaining == self.config.duration_ms(self.phase) {
            return None;
        }
        let time = if remaining < 0 {
            let seconds = -remaining / 1000; // overtime counts up in whole seconds
            format!("+{:02}:{:02}", seconds / 60, seconds % 60)
        } else {
            let seconds = (remaining + 999) / 1000; // round up, like the main display
            format!("{:02}:{:02}", seconds / 60, seconds % 60)
        };
        let mut title = String::new();
        if !self.running() {
            title.push_str("⏸ ");
        }
        if self.phase != Phase::Pomodoro {
            title.push_str("Break ");
        }
        title.push_str(&time);
        Some(title)
    }

    /// What Discord shows: the running phase with a countdown, or nothing.
    fn discord_presence(&self) -> Option<crate::discord::Presence> {
        if !self.config.discord_presence {
            return None;
        }
        let ends_at_ms = Some(self.ends_at?.timestamp_millis()); // nothing while paused
        let overtime = self.overtime_notified && self.phase == Phase::Pomodoro;
        let n = self.pomodoro_number;
        // The top line is the task's name alone, so long names fit; what you're
        // doing with it goes on the line below. Without a task, the top line says it.
        let (activity, task, number) = match self.phase {
            Phase::Pomodoro => ("Focusing", self.current_task.as_ref(), format!("Pomodoro #{n}")),
            Phase::ShortBreak => ("Short break", self.break_from.as_ref(), format!("after pomodoro #{n}")),
            Phase::LongBreak => ("Long break", self.break_from.as_ref(), format!("after pomodoro #{n}")),
        };
        let (details, mut state) = match task {
            Some(task) => (discord_line(&task.name), format!("{activity} · {number}")),
            None => (activity.to_string(), capitalize(&number)),
        };
        if overtime {
            state.push_str(" · overtime");
        }
        Some(crate::discord::Presence {
            details,
            state,
            // In overtime, count up from when the pomodoro's time ran out.
            since_ms: overtime.then_some(ends_at_ms).flatten(),
            ends_at_ms,
        })
    }

    /// Applies new settings, keeping the time already spent in the current phase.
    fn configure(&mut self, config: TimerConfig, now: DateTime<Utc>) {
        let elapsed = self.config.duration_ms(self.phase) - self.remaining_ms(now);
        self.config = config;
        // May be negative (past the end): overtime keeps counting, and otherwise
        // the next tick finishes the phase, crediting any overtime so far.
        let remaining = self.config.duration_ms(self.phase) - elapsed;
        match self.ends_at {
            Some(_) => self.ends_at = Some(now + chrono::Duration::milliseconds(remaining)),
            None => self.remaining_ms = remaining,
        }
    }
}

/// What `TimerState::due` says to do on a tick.
#[derive(Debug, PartialEq)]
enum Due {
    Nothing,
    Finish,
    StartOvertime,
}

/// How a phase ended.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Ending {
    /// Its time ran out: counts, with a sound and notification.
    Finished,
    /// Skipped: doesn't count, no notification.
    Skipped,
    /// "Take break" in overtime: counts (overtime included) and starts the break
    /// right away; no notification, since you asked for it.
    TookBreak,
}

/// What the frontend renders.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TimerSnapshot {
    phase: Phase,
    pomodoro_number: u32,
    running: bool,
    /// Milliseconds since the epoch when the phase ends, while running.
    ends_at: Option<i64>,
    /// Negative in overtime.
    remaining_ms: i64,
    duration_ms: i64,
    current_task_id: Option<i64>,
    /// Whether this phase may run past its end (a pomodoro with overtime on).
    overtime_allowed: bool,
}

/// Sent when a pomodoro runs to completion (not when skipped).
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroCompleted {
    /// Unique, so a pomodoro is never counted twice (e.g. once synced).
    pub id: String,
    pub task_id: Option<i64>,
    pub task_name: Option<String>,
    pub started_at: Option<DateTime<Utc>>,
    pub completed_at: DateTime<Utc>,
    /// Focused time: the pomodoro's length plus any overtime.
    pub duration_ms: i64,
    pub overtime_ms: i64,
}

pub struct Timer {
    state: Mutex<TimerState>,
    /// What the menu bar shows now, to only update it when it changes.
    menu_bar_title: Mutex<Option<Option<String>>>,
    /// What the window title shows now, likewise.
    window_title: Mutex<Option<String>>,
}

fn state_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    fs::create_dir_all(&dir).ok()?;
    Some(dir.join(STATE_FILE))
}

impl Timer {
    /// Loads the saved timer, honoring "start on launch".
    pub fn load(app: &AppHandle) -> Self {
        let saved: Option<TimerState> = state_path(app)
            .and_then(|p| fs::read_to_string(p).ok())
            .and_then(|s| serde_json::from_str(&s).ok());
        let mut state = saved.unwrap_or_else(|| TimerState::new(TimerConfig::default()));
        if !state.running() && state.config.start_on_launch {
            state.start(Utc::now());
        }
        Self {
            state: Mutex::new(state),
            menu_bar_title: Mutex::new(None),
            window_title: Mutex::new(None),
        }
    }

    /// Shows the time left and task in the window's title bar, when it changed.
    /// Shows the time left in the window title, when it changed.
    fn refresh_window_title(&self, app: &AppHandle) {
        let title = self.state.lock().unwrap().window_title(Utc::now());
        // Window and tray changes run on the main thread. Queue them rather
        // than wait: the main thread may be in a command waiting on this
        // timer's locks, and waiting on each other would freeze the app.
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let timer = handle.state::<Timer>();
            let mut shown = timer.window_title.lock().unwrap();
            if shown.as_ref() == Some(&title) {
                return;
            }
            if let Some(window) = handle.get_webview_window("main") {
                let _ = window.set_title(&title);
                *shown = Some(title);
            }
        });
    }

    /// Shows the time left next to the tray icon, when it changed.
    /// Not on Windows, which can't show text beside a tray icon.
    fn refresh_menu_bar(&self, app: &AppHandle) {
        self.refresh_window_title(app);
        if cfg!(target_os = "windows") {
            return;
        }
        let title = self.state.lock().unwrap().menu_bar_title(Utc::now());
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let timer = handle.state::<Timer>();
            let mut shown = timer.menu_bar_title.lock().unwrap();
            if shown.as_ref() == Some(&title) {
                return;
            }
            if let Some(tray) = handle.tray_by_id("main") {
                let _ = tray.set_title(title.as_deref());
                let tooltip = title.as_deref().map_or("Pomodorable".to_string(), |t| format!("Pomodorable · {t}"));
                let _ = tray.set_tooltip(Some(tooltip));
                *shown = Some(title);
            }
        });
    }

    fn snapshot_of(state: &TimerState, now: DateTime<Utc>) -> TimerSnapshot {
        TimerSnapshot {
            phase: state.phase,
            pomodoro_number: state.pomodoro_number,
            running: state.running(),
            ends_at: state.ends_at.map(|t| t.timestamp_millis()),
            remaining_ms: state.remaining_ms(now),
            duration_ms: state.config.duration_ms(state.phase),
            current_task_id: state.current_task.as_ref().map(|t| t.id),
            overtime_allowed: state.overtime_allowed(),
        }
    }

    pub fn snapshot(&self) -> TimerSnapshot {
        Self::snapshot_of(&self.state.lock().unwrap(), Utc::now())
    }

    /// Runs `f` on the state, then saves it and tells the frontend (and Discord).
    pub fn update(&self, app: &AppHandle, f: impl FnOnce(&mut TimerStateHandle)) {
        let (snapshot, presence) = {
            let mut state = self.state.lock().unwrap();
            let now = Utc::now();
            f(&mut TimerStateHandle {
                state: &mut state,
                now,
            });
            if let (Some(path), Ok(json)) = (state_path(app), serde_json::to_string(&*state)) {
                let _ = fs::write(path, json);
            }
            (Self::snapshot_of(&state, now), state.discord_presence())
        };
        let _ = app.emit("timer-state", snapshot);
        app.state::<crate::discord::Discord>().set(presence);
        self.refresh_menu_bar(app);
    }

    /// Moves to the next phase if the current one's time is up, or announces overtime.
    fn tick(&self, app: &AppHandle) {
        let due = self.state.lock().unwrap().due(Utc::now());
        match due {
            Due::Finish => complete_phase(app, Ending::Finished),
            Due::StartOvertime => self.start_overtime(app),
            Due::Nothing => {}
        }
        self.refresh_menu_bar(app);
    }

    /// The pomodoro's time is up but it keeps going: sound and notify once.
    fn start_overtime(&self, app: &AppHandle) {
        let mut alert = None;
        self.update(app, |t| {
            t.state.overtime_notified = true;
            alert = Some((t.state.config.sound.clone(), t.state.config.sound_volume));
        });
        if let Some((sound, volume)) = alert {
            notify(app, "Time's up!", "Keep going, or take a break when you're ready.", &sound, volume);
        }
    }
}

/// Mutable access to the timer for `Timer::update`.
pub struct TimerStateHandle<'a> {
    state: &'a mut TimerState,
    now: DateTime<Utc>,
}

impl TimerStateHandle<'_> {
    pub fn start(&mut self) {
        self.state.start(self.now);
    }
    pub fn pause(&mut self) {
        self.state.pause(self.now);
    }
    pub fn toggle(&mut self) {
        if self.state.running() {
            self.pause();
        } else {
            self.start();
        }
    }
    pub fn set_phase(&mut self, phase: Phase) {
        let run = self.state.running();
        self.state.enter_phase(phase, run, self.now);
    }
    pub fn configure(&mut self, config: TimerConfig) {
        self.state.configure(config, self.now);
    }
    pub fn set_current_task(&mut self, task: Option<CurrentTask>) {
        // Keep the break's task name current if it's renamed during the break.
        if let (Some(from), Some(task)) = (&mut self.state.break_from, &task) {
            if from.id == task.id {
                from.name = task.name.clone();
            }
        }
        self.state.current_task = task;
    }
}

/// Moves to the next phase. A pomodoro counts unless it was skipped; a
/// notification is sent only when the time ran out.
pub fn complete_phase(app: &AppHandle, ending: Ending) {
    let finished = ending != Ending::Skipped;
    let timer = app.state::<Timer>();
    let mut completed = None;
    let mut notification = None;
    let mut sound = String::new();
    let mut volume = default_volume();

    timer.update(app, |t| {
        let state = &mut *t.state;
        let now = t.now;
        let ended = state.phase;
        let next = state.next_phase();

        if ended == Phase::Pomodoro && finished {
            // Only announced overtime counts, not the moment a tick takes to notice the end.
            let overtime_ms = if state.overtime_notified { state.overtime_ms(now) } else { 0 };
            completed = Some(PomodoroCompleted {
                id: state.pomodoro_id(),
                task_id: state.current_task.as_ref().map(|t| t.id),
                task_name: state.current_task.as_ref().map(|t| t.name.clone()),
                started_at: state.started_at,
                completed_at: now,
                duration_ms: state.config.duration_ms(Phase::Pomodoro) + overtime_ms,
                overtime_ms,
            });
        }
        if ended != Phase::Pomodoro {
            state.pomodoro_number += 1;
        }

        // "Take break" means start it now; an overtime pomodoro ended by turning
        // the setting off waits, like any other.
        let run = ending == Ending::TookBreak || state.auto_start(next);
        state.enter_phase(next, run, now);

        if ending == Ending::Finished {
            sound = state.config.sound.clone();
            volume = state.config.sound_volume;
            notification = Some(match next {
                Phase::ShortBreak => ("Time's up!", "Time to take a short break."),
                Phase::LongBreak => ("Time's up!", "Time to take a long break."),
                Phase::Pomodoro => ("Break's over!", "Time to start your pomodoro."),
            });
        }
    });

    if let Some((title, body)) = notification {
        notify(app, title, body, &sound, volume);
    }
    if let Some(completed) = completed {
        // Already recorded if another device finished this same pomodoro first
        // (its record arrived through sync): then it isn't counted again.
        let recorded = crate::history::record(
            app,
            &crate::history::HistoryEntry {
                id: Some(completed.id.clone()),
                started_at: completed.started_at,
                completed_at: completed.completed_at,
                duration_ms: completed.duration_ms,
                overtime_ms: completed.overtime_ms,
                task_id: completed.task_id,
                task_name: completed.task_name.clone(),
            },
        );
        let new = recorded.unwrap_or_else(|e| {
            // Not saved, but it was finished: still credit it.
            eprintln!("{e}");
            true
        });
        if new {
            let _ = app.emit("pomodoro-completed", completed);
        }
    }
}

/// Shows a notification with the configured sound ("none" for silence).
/// Discord's limit for a line of a status, in characters.
const DISCORD_LINE_MAX: usize = 128;

/// Shortens text to fit a line of a Discord status.
fn discord_line(text: &str) -> String {
    if text.chars().count() > DISCORD_LINE_MAX {
        text.chars().take(DISCORD_LINE_MAX - 1).collect::<String>() + "…"
    } else {
        text.to_string()
    }
}

fn capitalize(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

fn notify(app: &AppHandle, title: &str, body: &str, sound: &str, volume: f64) {
    let mut builder = app.notification().builder().title(title).body(body);
    // The app plays the sound itself, so it works even when notifications are
    // blocked (and in dev builds, whose notifications the OS files under the terminal).
    // Only system sounds can fall back to the notification's own sound.
    if !play_sound(sound, volume) && is_sound(sound) && built_in(sound).is_none() {
        builder = builder.sound(sound);
    }
    let _ = builder.show();
}

fn is_sound(sound: &str) -> bool {
    !sound.is_empty() && !sound.eq_ignore_ascii_case("none")
}

/// Where this platform keeps its system sounds, and their file extension.
fn sound_dir() -> Option<(PathBuf, &'static str)> {
    #[cfg(target_os = "macos")]
    return Some((PathBuf::from("/System/Library/Sounds"), "aiff"));
    #[cfg(target_os = "windows")]
    {
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
        return Some((PathBuf::from(root).join("Media"), "wav"));
    }
    #[cfg(target_os = "linux")]
    return Some((PathBuf::from("/usr/share/sounds/freedesktop/stereo"), "oga"));
    #[allow(unreachable_code)]
    None
}

/// The app's own sounds (src-tauri/sounds/, synthesized, not samples): the same
/// on every platform. Marimba is the free default; the rest are unlocked in the
/// shop (see src/lib/rewards.svelte.ts).
const BUILT_IN_SOUNDS: [(&str, &str, &[u8]); 5] = [
    ("Pomodorable Marimba", "marimba.wav", include_bytes!("../sounds/marimba.wav")),
    ("Pomodorable Kalimba", "kalimba.wav", include_bytes!("../sounds/kalimba.wav")),
    ("Pomodorable Woodblock", "woodblock.wav", include_bytes!("../sounds/woodblock.wav")),
    ("Pomodorable Chime", "chime.wav", include_bytes!("../sounds/chime.wav")),
    ("Pomodorable Bowl", "bowl.wav", include_bytes!("../sounds/bowl.wav")),
];
pub const APP_SOUND: &str = BUILT_IN_SOUNDS[0].0;
const DEFAULT_SOUND: &str = APP_SOUND;

/// The folder the app's sounds were written to, for the system player to play.
static SOUND_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

fn built_in(sound: &str) -> Option<&'static (&'static str, &'static str, &'static [u8])> {
    BUILT_IN_SOUNDS.iter().find(|(name, ..)| *name == sound)
}

/// Writes the app's sounds to its cache folder (once per launch, skipping files
/// that are already current), since the system players need files.
pub fn install_sounds(app: &AppHandle) {
    let dir = app.path().app_cache_dir().unwrap_or_else(|_| std::env::temp_dir());
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    for (_, file, wav) in BUILT_IN_SOUNDS {
        let path = dir.join(file);
        if !fs::read(&path).is_ok_and(|bytes| bytes == wav) {
            let _ = fs::write(&path, wav);
        }
    }
    let _ = SOUND_DIR.set(dir);
}

/// Every notification sound on this platform: the app's own, then system sounds.
fn available_sounds() -> Vec<String> {
    BUILT_IN_SOUNDS.iter().map(|(name, ..)| name.to_string()).chain(system_sounds()).collect()
}

/// The system sounds available on this platform, by name.
fn system_sounds() -> Vec<String> {
    let Some((dir, ext)) = sound_dir() else {
        return Vec::new();
    };
    let mut names: Vec<String> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case(ext)))
        .filter_map(|p| p.file_stem()?.to_str().map(str::to_string))
        .collect();
    names.sort_by_key(|n| n.to_lowercase());
    names
}

/// Path of a system sound by name, if it exists. Only plain names: the sound comes from the webview.
fn sound_path(sound: &str) -> Option<PathBuf> {
    if let Some((_, file, _)) = built_in(sound) {
        let path = SOUND_DIR.get()?.join(file);
        return path.is_file().then_some(path);
    }
    if !is_sound(sound)
        || !sound.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_'))
    {
        return None;
    }
    let (dir, ext) = sound_dir()?;
    let path = dir.join(format!("{sound}.{ext}"));
    path.is_file().then_some(path)
}

/// Plays a system sound by name at `volume` (1.0 = normal), without waiting for it.
/// Returns whether it played. Windows ignores the volume: its player has none.
fn play_sound(sound: &str, volume: f64) -> bool {
    let Some(path) = sound_path(sound) else {
        return false;
    };
    let volume = if volume.is_finite() { volume.clamp(0.0, MAX_VOLUME) } else { 1.0 };
    #[cfg(target_os = "macos")]
    let child = std::process::Command::new("/usr/bin/afplay")
        .arg("--volume")
        .arg(volume.to_string())
        .arg(&path)
        .spawn();
    #[cfg(target_os = "windows")]
    let child = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        // The path goes in an environment variable, never spliced into the script
        // (-Command joins any extra arguments into the script text).
        std::process::Command::new("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "(New-Object System.Media.SoundPlayer $env:POMODORABLE_SOUND).PlaySync()",
            ])
            .env("POMODORABLE_SOUND", &path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
    };
    #[cfg(target_os = "linux")]
    let child = std::process::Command::new("paplay")
        .arg(format!("--volume={}", (volume * 65536.0).round() as u32)) // 65536 = normal
        .arg(&path)
        .spawn();
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    let child: std::io::Result<std::process::Child> = {
        let _ = (path, volume);
        Err(std::io::ErrorKind::Unsupported.into())
    };
    match child {
        Ok(mut child) => {
            // Reap the process when it finishes so it doesn't linger as a zombie.
            std::thread::spawn(move || child.wait());
            true
        }
        Err(_) => false,
    }
}

#[derive(Serialize)]
pub struct SoundList {
    sounds: Vec<String>,
    default: String,
}

/// The notification sounds this platform offers, and which one to use by default.
#[tauri::command]
pub fn list_notification_sounds() -> SoundList {
    SoundList { sounds: available_sounds(), default: DEFAULT_SOUND.to_string() }
}

/// Ticks the timer from a background task, independent of the webview.
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(TICK);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            app.state::<Timer>().tick(&app);
        }
    });
}

// --- Commands

#[tauri::command]
pub fn timer_get(timer: tauri::State<'_, Timer>) -> TimerSnapshot {
    timer.snapshot()
}

/// The part of the timer shared with the user's other devices.
#[tauri::command]
pub fn timer_get_synced(timer: tauri::State<'_, Timer>) -> SyncedTimer {
    timer.state.lock().unwrap().synced()
}

/// Takes on the timer from another device.
#[tauri::command]
pub fn timer_apply_synced(app: AppHandle, timer: tauri::State<'_, Timer>, synced: SyncedTimer) {
    if timer.state.lock().unwrap().synced() == synced {
        return;
    }
    timer.update(&app, |t| t.state.apply_synced(synced));
    timer.refresh_menu_bar(&app);
}

/// The saved timer settings, to restore the frontend's settings if its storage is empty.
#[tauri::command]
pub fn timer_get_config(timer: tauri::State<'_, Timer>) -> TimerConfig {
    timer.state.lock().unwrap().config.clone()
}

#[tauri::command]
pub fn timer_toggle(app: AppHandle, timer: tauri::State<'_, Timer>) {
    timer.update(&app, |t| t.toggle());
}

#[tauri::command]
pub fn timer_set_phase(app: AppHandle, timer: tauri::State<'_, Timer>, phase: Phase) {
    timer.update(&app, |t| t.set_phase(phase));
}

/// Plays a notification sound from settings, so it can be previewed.
#[tauri::command]
pub fn preview_notification_sound(app: AppHandle, sound: String, volume: f64) {
    // Just the sound where the app can play it; elsewhere it needs a notification.
    if !play_sound(&sound, volume) {
        notify(&app, "Sound preview", &format!("This is the \"{sound}\" sound."), &sound, volume);
    }
}

#[tauri::command]
/// Skips to the next phase. In overtime this is "Take break": the pomodoro counts.
pub fn timer_skip(app: AppHandle, timer: tauri::State<'_, Timer>) {
    let in_overtime = {
        let state = timer.state.lock().unwrap();
        state.phase == Phase::Pomodoro && state.overtime_notified
    };
    complete_phase(&app, if in_overtime { Ending::TookBreak } else { Ending::Skipped });
}

#[tauri::command]
pub fn timer_configure(app: AppHandle, timer: tauri::State<'_, Timer>, config: TimerConfig) {
    timer.update(&app, |t| t.configure(config));
}

#[tauri::command]
pub fn timer_set_current_task(
    app: AppHandle,
    timer: tauri::State<'_, Timer>,
    task: Option<CurrentTask>,
) {
    timer.update(&app, |t| t.set_current_task(task));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(seconds: i64) -> DateTime<Utc> {
        DateTime::from_timestamp(1_800_000_000 + seconds, 0).unwrap()
    }

    fn timer() -> TimerState {
        TimerState::new(TimerConfig {
            pomodoro_minutes: 25.0,
            short_break_minutes: 5.0,
            long_break_minutes: 15.0,
            ..TimerConfig::default()
        })
    }

    #[test]
    fn keeps_time_from_the_clock_across_pause_and_resume() {
        let mut t = timer();
        t.start(at(0));
        assert_eq!(t.remaining_ms(at(60)), 24 * 60_000);
        t.pause(at(60));
        // Time doesn't pass while paused.
        assert_eq!(t.remaining_ms(at(600)), 24 * 60_000);
        t.start(at(600));
        assert_eq!(t.remaining_ms(at(660)), 23 * 60_000);
        assert_eq!(t.remaining_ms(at(10_000)), 0);
    }

    #[test]
    fn the_apps_sound_is_the_default_everywhere_and_long_enough_to_notice() {
        assert_eq!(TimerConfig::default().sound, APP_SOUND);
        assert_eq!(list_notification_sounds().sounds.first().map(String::as_str), Some(APP_SOUND));
        assert_eq!(list_notification_sounds().default, APP_SOUND);
        // A 16-bit mono 44.1 kHz WAV: the data after the 44-byte header sets its length.
        for (name, _, wav) in BUILT_IN_SOUNDS {
            // A 16-bit mono 44.1 kHz WAV: the data after the 44-byte header sets its length.
            assert_eq!(&wav[..4], b"RIFF", "{name}");
            assert_eq!(&wav[8..12], b"WAVE", "{name}");
            let seconds = (wav.len() - 44) as f64 / (2.0 * 44_100.0);
            assert!(seconds >= 1.5, "{name} is {seconds:.2} s");
        }
        let wav = BUILT_IN_SOUNDS[0].2;
        let seconds = (wav.len() - 44) as f64 / (2.0 * 44_100.0);
        assert!(seconds >= 1.5, "the sound is {seconds:.2} s");
    }

    fn overtime_timer() -> TimerState {
        let mut t = timer();
        t.config.allow_overtime = true;
        t
    }

    #[test]
    fn overtime_keeps_a_pomodoro_running_and_announces_it_once() {
        let mut t = overtime_timer();
        t.start(at(0));
        assert_eq!(t.due(at(25 * 60 - 1)), Due::Nothing);
        assert_eq!(t.due(at(25 * 60)), Due::StartOvertime, "time's up: announce");
        t.overtime_notified = true;
        assert_eq!(t.due(at(30 * 60)), Due::Nothing, "only once");
        assert_eq!(t.remaining_ms(at(25 * 60 + 192)), -192_000);
        assert_eq!(t.overtime_ms(at(25 * 60 + 192)), 192_000);
        assert_eq!(t.countdown(at(25 * 60 + 192)).as_deref(), Some("+03:12"));
    }

    #[test]
    fn pausing_freezes_overtime() {
        let mut t = overtime_timer();
        t.start(at(0));
        t.overtime_notified = true;
        t.pause(at(26 * 60));
        assert_eq!(t.overtime_ms(at(40 * 60)), 60_000);
        assert_eq!(t.countdown(at(40 * 60)).as_deref(), Some("⏸ +01:00"));
        t.start(at(40 * 60));
        assert_eq!(t.overtime_ms(at(41 * 60)), 120_000);
        assert_eq!(t.due(at(41 * 60)), Due::Nothing);
    }

    #[test]
    fn without_overtime_a_pomodoro_finishes_at_zero() {
        let mut t = timer();
        t.start(at(0));
        assert_eq!(t.due(at(25 * 60)), Due::Finish);
        assert_eq!(t.remaining_ms(at(26 * 60)), 0);
        assert_eq!(t.overtime_ms(at(25 * 60)), 0);
    }

    #[test]
    fn overtime_ends_by_itself_at_its_limit() {
        let mut t = overtime_timer(); // 25-minute pomodoros: up to 50 minutes over
        t.start(at(0));
        t.overtime_notified = true;
        assert_eq!(t.due(at(75 * 60 - 1)), Due::Nothing);
        assert_eq!(t.due(at(75 * 60)), Due::Finish);
        // Asleep through it: no more than the limit counts.
        assert_eq!(t.overtime_ms(at(48 * 3600)), 50 * 60_000);

        t.config.max_overtime_minutes = Some(10.0);
        assert_eq!(t.due(at(35 * 60)), Due::Finish);
        t.config.max_overtime_minutes = Some(1e9);
        assert_eq!(t.config.max_overtime_ms(), 20 * 3600 * 1000, "never more than 20 hours");
    }

    #[test]
    fn breaks_never_run_over() {
        let mut t = overtime_timer();
        t.enter_phase(Phase::ShortBreak, true, at(0));
        assert_eq!(t.due(at(5 * 60)), Due::Finish);
        assert_eq!(t.overtime_ms(at(6 * 60)), 0);
    }

    #[test]
    fn turning_overtime_off_mid_overtime_keeps_the_credit() {
        let mut t = overtime_timer();
        t.start(at(0));
        t.overtime_notified = true;
        let mut config = t.config.clone();
        config.allow_overtime = false;
        t.configure(config, at(27 * 60));
        assert_eq!(t.due(at(27 * 60)), Due::Finish, "finishes on the next tick");
        assert_eq!(t.overtime_ms(at(27 * 60)), 120_000);
    }

    #[test]
    fn changing_the_length_in_overtime_keeps_counting() {
        let mut t = overtime_timer();
        t.start(at(0));
        t.overtime_notified = true;
        let mut config = t.config.clone();
        config.pomodoro_minutes = 20.0;
        t.configure(config, at(26 * 60));
        assert_eq!(t.overtime_ms(at(26 * 60)), 6 * 60_000, "now 6 minutes past a 20-minute end");
    }

    #[test]
    fn discord_counts_up_in_overtime() {
        let mut t = overtime_timer();
        t.config.discord_presence = true;
        t.start(at(0));
        let p = t.discord_presence().unwrap();
        assert_eq!((p.since_ms, p.details.as_str(), p.state.as_str()), (None, "Focusing", "Pomodoro #1"));
        t.overtime_notified = true;
        let p = t.discord_presence().unwrap();
        assert_eq!(p.since_ms, Some(at(25 * 60).timestamp_millis()));
        assert_eq!(p.state, "Pomodoro #1 · overtime");
        t.current_task = Some(CurrentTask { id: 1, name: "Write report".into() });
        let p = t.discord_presence().unwrap();
        assert_eq!((p.details.as_str(), p.state.as_str()), ("Write report", "Focusing · Pomodoro #1 · overtime"));
    }

    #[test]
    fn a_phase_remembers_when_it_started() {
        let mut t = timer();
        t.start(at(10));
        t.pause(at(20));
        t.start(at(30));
        assert_eq!(t.started_at, Some(at(10)), "pauses don't move it");
        t.enter_phase(Phase::ShortBreak, true, at(100));
        assert_eq!(t.started_at, Some(at(100)));
        assert!(!t.overtime_notified);
    }

    #[test]
    fn a_pomodoro_keeps_one_id_until_the_next() {
        let mut t = timer();
        assert_eq!(t.pomodoro_id, None, "not started yet");
        t.start(at(0));
        let first = t.pomodoro_id.clone().expect("made on start");
        t.pause(at(10));
        t.start(at(20));
        assert_eq!(t.pomodoro_id.as_ref(), Some(&first), "pausing keeps it");
        t.enter_phase(Phase::ShortBreak, true, at(30));
        assert_eq!(t.pomodoro_id, None, "breaks have none");
        t.enter_phase(Phase::Pomodoro, true, at(40));
        assert!(t.pomodoro_id.is_some() && t.pomodoro_id.as_ref() != Some(&first), "a new pomodoro, a new id");
    }

    #[test]
    fn another_device_takes_on_the_synced_timer() {
        let mut a = timer();
        a.start(at(0));
        a.current_task = Some(CurrentTask { id: 1, name: "Mine".into() });
        let mut b = timer();
        b.current_task = Some(CurrentTask { id: 2, name: "Theirs".into() });
        b.apply_synced(a.synced());
        assert_eq!(b.synced(), a.synced());
        assert_eq!(b.remaining_ms(at(60)), a.remaining_ms(at(60)));
        assert_eq!(b.current_task.as_ref().map(|t| t.id), Some(2), "each device keeps its own current task");
    }

    #[test]
    fn window_title_shows_time_left_and_task() {
        let mut t = timer();
        assert_eq!(t.window_title(at(0)), "Pomodorable");
        t.current_task = Some(CurrentTask { id: 1, name: "Write report".into() });
        assert_eq!(t.window_title(at(0)), "Write report – Pomodorable");
        t.start(at(0));
        assert_eq!(t.window_title(at(78)), "23:42 · Write report – Pomodorable");
        t.pause(at(78));
        assert_eq!(t.window_title(at(90)), "⏸ 23:42 · Write report – Pomodorable");
        // Breaks don't name the task, and still show the time with the tray countdown off.
        t.config.show_in_menu_bar = false;
        t.enter_phase(Phase::ShortBreak, true, at(100));
        assert_eq!(t.window_title(at(160)), "Break 04:00 – Pomodorable");
    }

    #[test]
    fn changing_a_duration_keeps_the_time_already_spent() {
        let mut t = timer();
        t.start(at(0));
        let mut config = t.config.clone();
        config.pomodoro_minutes = 30.0;
        t.configure(config, at(10 * 60));
        assert_eq!(t.remaining_ms(at(10 * 60)), 20 * 60_000);

        // Shortening below the time spent ends the phase right away.
        let mut config = t.config.clone();
        config.pomodoro_minutes = 5.0;
        t.configure(config, at(10 * 60));
        assert_eq!(t.remaining_ms(at(10 * 60)), 0);
    }

    #[test]
    fn every_fourth_pomodoro_is_followed_by_a_long_break() {
        let mut t = timer();
        for n in 1..=4 {
            t.pomodoro_number = n;
            t.phase = Phase::Pomodoro;
            let expected = if n == 4 { Phase::LongBreak } else { Phase::ShortBreak };
            assert_eq!(t.next_phase(), expected, "after pomodoro {n}");
        }
        t.phase = Phase::ShortBreak;
        assert_eq!(t.next_phase(), Phase::Pomodoro);
    }

    #[test]
    fn long_break_interval_is_configurable() {
        let mut t = timer();
        t.config.long_break_interval = 2;
        t.phase = Phase::Pomodoro;
        t.pomodoro_number = 1;
        assert_eq!(t.next_phase(), Phase::ShortBreak);
        t.pomodoro_number = 2;
        assert_eq!(t.next_phase(), Phase::LongBreak);
        // An interval of 0 is treated as 1 (every break is long) instead of panicking.
        t.config.long_break_interval = 0;
        assert_eq!(t.next_phase(), Phase::LongBreak);
    }

    #[test]
    fn menu_bar_shows_time_left_only_once_started() {
        let mut t = timer();
        assert_eq!(t.menu_bar_title(at(0)), None);
        t.start(at(0));
        assert_eq!(t.menu_bar_title(at(1)).as_deref(), Some("24:59"));
        t.pause(at(90));
        assert_eq!(t.menu_bar_title(at(90)).as_deref(), Some("⏸ 23:30"));
        t.config.show_in_menu_bar = false;
        assert_eq!(t.menu_bar_title(at(90)), None);
        t.config.show_in_menu_bar = true;
        t.enter_phase(Phase::ShortBreak, true, at(100));
        assert_eq!(t.menu_bar_title(at(100)).as_deref(), Some("Break 05:00"));
        t.pause(at(160));
        assert_eq!(t.menu_bar_title(at(160)).as_deref(), Some("⏸ Break 04:00"));
    }

    #[test]
    fn discord_shows_only_a_running_phase_when_enabled() {
        let mut t = timer();
        t.start(at(0));
        assert_eq!(t.discord_presence(), None, "off by default");

        t.config.discord_presence = true;
        t.current_task = Some(CurrentTask { id: 1, name: "Write report".into() });
        let p = t.discord_presence().unwrap();
        assert_eq!((p.details.as_str(), p.state.as_str()), ("Write report", "Focusing · Pomodoro #1"));
        assert_eq!(p.ends_at_ms, Some(at(25 * 60).timestamp_millis()));

        t.pause(at(60));
        assert_eq!(t.discord_presence(), None, "nothing while paused");
    }

    #[test]
    fn discord_shows_what_a_break_is_from() {
        let mut t = timer();
        t.config.discord_presence = true;
        let report = CurrentTask { id: 1, name: "Write report".into() };
        t.current_task = Some(report.clone());
        t.enter_phase(Phase::ShortBreak, true, at(0));
        // Completing the task during the break moves the next one to the top.
        t.current_task = Some(CurrentTask { id: 2, name: "Email".into() });
        let lines = |t: &TimerState| {
            let p = t.discord_presence().unwrap();
            (p.details, p.state)
        };
        assert_eq!(lines(&t), ("Write report".into(), "Short break · after pomodoro #1".into()));

        t.enter_phase(Phase::LongBreak, true, at(1));
        assert_eq!(lines(&t), ("Write report".into(), "Long break · after pomodoro #1".into()));

        t.enter_phase(Phase::Pomodoro, true, at(2));
        assert_eq!(lines(&t), ("Email".into(), "Focusing · Pomodoro #1".into()));
        t.current_task = None;
        t.enter_phase(Phase::ShortBreak, true, at(3));
        assert_eq!(lines(&t), ("Short break".into(), "After pomodoro #1".into()));
    }

    #[test]
    fn long_task_names_fit_in_discord() {
        let task = CurrentTask { id: 1, name: "é".repeat(300) };
        let line = discord_line(&task.name);
        assert_eq!(line.chars().count(), DISCORD_LINE_MAX);
        assert!(line.ends_with('…'));
        assert_eq!(discord_line("Email"), "Email");
    }

    #[test]
    fn auto_start_follows_the_setting() {
        let mut t = timer();
        t.config.auto_start_next = AutoStart::Breaks;
        assert!(t.auto_start(Phase::ShortBreak));
        assert!(!t.auto_start(Phase::Pomodoro));
        t.config.auto_start_next = AutoStart::Never;
        assert!(!t.auto_start(Phase::LongBreak));
        t.config.auto_start_next = AutoStart::Always;
        assert!(t.auto_start(Phase::Pomodoro));
    }
}
