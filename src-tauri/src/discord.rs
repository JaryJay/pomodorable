//! Discord Rich Presence: shows what you're focusing on while a pomodoro runs.
//!
//! A background thread owns the Discord connection, so a missing or slow Discord
//! never blocks the app. It keeps the latest presence and (re)connects as needed.

use std::{
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
        Mutex,
    },
    thread,
    time::Duration,
};

use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};

/// The Pomodorable application on Discord's developer portal.
const CLIENT_ID: &str = "1224191406919258152";
/// How often to retry connecting while Discord isn't running.
const RETRY: Duration = Duration::from_secs(15);

/// What to show on Discord.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Presence {
    pub details: String,
    pub state: String,
    /// Epoch milliseconds when the phase ends; Discord shows a countdown.
    pub ends_at_ms: Option<i64>,
    /// Epoch milliseconds to count up from instead (overtime); Discord shows time elapsed.
    pub since_ms: Option<i64>,
}

pub struct Discord {
    sender: Mutex<Sender<Option<Presence>>>,
    /// The last presence sent, to skip repeats.
    last: Mutex<Option<Option<Presence>>>,
}

impl Discord {
    pub fn start() -> Self {
        let (sender, receiver) = mpsc::channel();
        thread::Builder::new()
            .name("discord-presence".into())
            .spawn(move || run(receiver))
            .expect("failed to start the Discord thread");
        Self {
            sender: Mutex::new(sender),
            last: Mutex::new(None),
        }
    }

    /// Shows `presence` on Discord, or clears it with `None`.
    pub fn set(&self, presence: Option<Presence>) {
        let mut last = self.last.lock().unwrap();
        if last.as_ref() == Some(&presence) {
            return;
        }
        *last = Some(presence.clone());
        let _ = self.sender.lock().unwrap().send(presence);
    }
}

fn run(receiver: Receiver<Option<Presence>>) {
    let mut client = DiscordIpcClient::new(CLIENT_ID);
    let mut connected = false;
    let mut wanted: Option<Presence> = None;
    // Whether Discord shows something other than `wanted`.
    let mut dirty = false;

    loop {
        // Wait for a change; while out of sync with Discord, wake up to retry.
        let timeout = if dirty { RETRY } else { Duration::from_secs(3600) };
        match receiver.recv_timeout(timeout) {
            Ok(presence) => {
                wanted = presence;
                dirty = true;
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        // Take the newest presence if several arrived at once.
        while let Ok(presence) = receiver.try_recv() {
            wanted = presence;
        }
        if !dirty {
            continue;
        }

        if wanted.is_none() && !connected {
            dirty = false; // nothing shown, nothing to clear
            continue;
        }
        if !connected {
            connected = client.connect().is_ok();
            if !connected {
                continue; // Discord isn't running; retry later
            }
        }

        let result = match &wanted {
            Some(p) => client.set_activity(activity(p)),
            None => client.clear_activity(),
        };
        if result.is_ok() {
            dirty = false;
        } else {
            // Discord was closed; reconnect on the next try.
            let _ = client.close();
            connected = false;
        }
    }

    if connected {
        let _ = client.close();
    }
}

fn activity(p: &Presence) -> activity::Activity<'_> {
    let mut activity = activity::Activity::new()
        .details(p.details.as_str())
        .state(p.state.as_str())
        .assets(
            activity::Assets::new()
                .large_image("image_0")
                .large_text("Pomodorable"),
        );
    if let Some(since) = p.since_ms {
        activity = activity.timestamps(activity::Timestamps::new().start(since));
    } else if let Some(end) = p.ends_at_ms {
        activity = activity.timestamps(activity::Timestamps::new().end(end));
    }
    activity
}
