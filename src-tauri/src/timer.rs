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
        }
    }
}

impl TimerConfig {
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
#[derive(Serialize, Deserialize, Clone, Debug)]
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
        }
    }

    fn running(&self) -> bool {
        self.ends_at.is_some()
    }

    fn remaining_ms(&self, now: DateTime<Utc>) -> i64 {
        match self.ends_at {
            Some(end) => (end - now).num_milliseconds().max(0),
            None => self.remaining_ms,
        }
    }

    fn start(&mut self, now: DateTime<Utc>) {
        if self.ends_at.is_none() {
            self.ends_at = Some(now + chrono::Duration::milliseconds(self.remaining_ms));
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
        let seconds = (remaining + 999) / 1000; // round up, like the main display
        let time = format!("{:02}:{:02}", seconds / 60, seconds % 60);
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
        Some(match self.phase {
            Phase::Pomodoro => crate::discord::Presence {
                details: with_task("Focusing", "on", self.current_task.as_ref()),
                state: format!("Pomodoro #{}", self.pomodoro_number),
                ends_at_ms,
            },
            Phase::ShortBreak | Phase::LongBreak => crate::discord::Presence {
                details: with_task(
                    if self.phase == Phase::LongBreak { "On a long break" } else { "On a short break" },
                    "from",
                    self.break_from.as_ref(),
                ),
                state: format!("After pomodoro #{}", self.pomodoro_number),
                ends_at_ms,
            },
        })
    }

    /// Applies new settings, keeping the time already spent in the current phase.
    fn configure(&mut self, config: TimerConfig, now: DateTime<Utc>) {
        let elapsed = self.config.duration_ms(self.phase) - self.remaining_ms(now);
        self.config = config;
        let remaining = (self.config.duration_ms(self.phase) - elapsed).max(0);
        match self.ends_at {
            Some(_) => self.ends_at = Some(now + chrono::Duration::milliseconds(remaining)),
            None => self.remaining_ms = remaining,
        }
    }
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
    remaining_ms: i64,
    duration_ms: i64,
    current_task_id: Option<i64>,
}

/// Sent when a pomodoro runs to completion (not when skipped).
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroCompleted {
    pub task_id: Option<i64>,
    pub task_name: Option<String>,
    pub completed_at: DateTime<Utc>,
    pub duration_ms: i64,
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
    fn refresh_window_title(&self, app: &AppHandle) {
        let title = self.state.lock().unwrap().window_title(Utc::now());
        let mut shown = self.window_title.lock().unwrap();
        if shown.as_ref() == Some(&title) {
            return;
        }
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_title(&title);
            *shown = Some(title);
        }
    }

    /// Shows the time left next to the tray icon, when it changed.
    /// Not on Windows, which can't show text beside a tray icon.
    fn refresh_menu_bar(&self, app: &AppHandle) {
        self.refresh_window_title(app);
        if cfg!(target_os = "windows") {
            return;
        }
        let title = self.state.lock().unwrap().menu_bar_title(Utc::now());
        let mut shown = self.menu_bar_title.lock().unwrap();
        if shown.as_ref() == Some(&title) {
            return;
        }
        if let Some(tray) = app.tray_by_id("main") {
            let _ = tray.set_title(title.as_deref());
            let tooltip = title.as_deref().map_or("Pomodorable".to_string(), |t| format!("Pomodorable · {t}"));
            let _ = tray.set_tooltip(Some(tooltip));
            *shown = Some(title);
        }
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

    /// Moves to the next phase if the current one's time is up.
    fn tick(&self, app: &AppHandle) {
        let finished = {
            let state = self.state.lock().unwrap();
            matches!(state.ends_at, Some(end) if Utc::now() >= end)
        };
        if finished {
            complete_phase(app, true);
        }
        self.refresh_menu_bar(app);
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

/// Moves to the next phase. `finished` is true when the phase ran out (rather
/// than being skipped): only then is a pomodoro counted and a notification sent.
pub fn complete_phase(app: &AppHandle, finished: bool) {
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
            completed = Some(PomodoroCompleted {
                task_id: state.current_task.as_ref().map(|t| t.id),
                task_name: state.current_task.as_ref().map(|t| t.name.clone()),
                completed_at: now,
                duration_ms: state.config.duration_ms(Phase::Pomodoro),
            });
        }
        if ended != Phase::Pomodoro {
            state.pomodoro_number += 1;
        }

        let run = state.auto_start(next);
        state.enter_phase(next, run, now);

        if finished {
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
        crate::history::record(
            app,
            &crate::history::HistoryEntry {
                completed_at: completed.completed_at,
                duration_ms: completed.duration_ms,
                task_id: completed.task_id,
                task_name: completed.task_name.clone(),
            },
        );
        let _ = app.emit("pomodoro-completed", completed);
    }
}

/// Shows a notification with the configured sound ("none" for silence).
/// Discord's limit for a line of a status, in characters.
const DISCORD_LINE_MAX: usize = 128;

/// "Focusing" + "on" + task → "Focusing on “task”", shortening long names to fit Discord.
fn with_task(text: &str, preposition: &str, task: Option<&CurrentTask>) -> String {
    let Some(task) = task else {
        return text.to_string();
    };
    let room = DISCORD_LINE_MAX - text.chars().count() - preposition.chars().count() - 4; // spaces, quotes
    let name: String = if task.name.chars().count() > room {
        task.name.chars().take(room - 1).collect::<String>() + "…"
    } else {
        task.name.clone()
    };
    format!("{text} {preposition} “{name}”")
}

fn notify(app: &AppHandle, title: &str, body: &str, sound: &str, volume: f64) {
    let mut builder = app.notification().builder().title(title).body(body);
    // The app plays the sound itself, so it works even when notifications are
    // blocked (and in dev builds, whose notifications the OS files under the terminal).
    // Only system sounds can fall back to the notification's own sound.
    if !play_sound(sound, volume) && is_sound(sound) && sound != APP_SOUND {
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

/// The app's own sound (src-tauri/sounds/marimba.wav, synthesized, not a sample):
/// the default everywhere, so every platform sounds the same out of the box.
pub const APP_SOUND: &str = "Pomodorable Marimba";
const SOUND_WAV: &[u8] = include_bytes!("../sounds/marimba.wav");
const DEFAULT_SOUND: &str = APP_SOUND;

/// Where the app's sound was written to disk, for the system player to play.
static SOUND_PATH: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// Writes the app's sound to its cache folder (once per launch), since
/// the system players need a file.
pub fn install_sounds(app: &AppHandle) {
    let dir = app.path().app_cache_dir().unwrap_or_else(|_| std::env::temp_dir());
    let path = dir.join("marimba.wav");
    let current = fs::read(&path).is_ok_and(|bytes| bytes == SOUND_WAV);
    if current || (fs::create_dir_all(&dir).is_ok() && fs::write(&path, SOUND_WAV).is_ok()) {
        let _ = SOUND_PATH.set(path);
    }
}

/// Every notification sound on this platform: the app's own, then system sounds.
fn available_sounds() -> Vec<String> {
    std::iter::once(APP_SOUND.to_string()).chain(system_sounds()).collect()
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
    if sound == APP_SOUND {
        return SOUND_PATH.get().cloned();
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
pub fn timer_skip(app: AppHandle) {
    complete_phase(&app, false);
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
        assert_eq!(&SOUND_WAV[..4], b"RIFF");
        assert_eq!(&SOUND_WAV[8..12], b"WAVE");
        let seconds = (SOUND_WAV.len() - 44) as f64 / (2.0 * 44_100.0);
        assert!(seconds >= 1.5, "the sound is {seconds:.2} s");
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
        assert_eq!(p.details, "Focusing on “Write report”");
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
        assert_eq!(t.discord_presence().unwrap().details, "On a short break from “Write report”");

        t.enter_phase(Phase::LongBreak, true, at(1));
        assert_eq!(t.discord_presence().unwrap().details, "On a long break from “Write report”");

        t.enter_phase(Phase::Pomodoro, true, at(2));
        assert_eq!(t.discord_presence().unwrap().details, "Focusing on “Email”");
        t.current_task = None;
        t.enter_phase(Phase::ShortBreak, true, at(3));
        assert_eq!(t.discord_presence().unwrap().details, "On a short break");
    }

    #[test]
    fn long_task_names_fit_in_discord() {
        let task = CurrentTask { id: 1, name: "é".repeat(300) };
        let line = with_task("On a short break", "from", Some(&task));
        assert_eq!(line.chars().count(), DISCORD_LINE_MAX);
        assert!(line.ends_with("…”"));
        let short = CurrentTask { id: 1, name: "x".repeat(10) };
        assert_eq!(with_task("Focusing", "on", Some(&short)), format!("Focusing on “{}”", "x".repeat(10)));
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
