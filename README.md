# Pomodorable

A desktop pomodoro timer that lives in your menu bar.

- **Timer** with configurable pomodoro, short and long break lengths, auto-start
  rules, and notification sounds. It keeps time from the clock in the Rust side
  of the app, so it stays accurate while the window is hidden and carries on
  across restarts.
- **Menu bar countdown**: closing the window keeps the app running in the menu
  bar, with the time left next to its icon.
- **Tasks** you edit in place: optional pomodoro estimates, notes, drag or
  keyboard reordering, and undo/redo for everything.
- **Google Calendar**: five minutes before a calendar event starts, it becomes a
  task and you get a notification. Renames and deletions in Calendar sync to
  the task (Calendar → Pomodorable only).
- **Stats**: pomodoros and focus time per day, and your top tasks.
- **Discord status** (optional): show what you're focusing on.
- **Keyboard-first**: press <kbd>?</kbd> in the app to see every shortcut.

Built with [Tauri 2](https://v2.tauri.app), [Svelte 5](https://svelte.dev),
[Tailwind CSS 4](https://tailwindcss.com) and [bits-ui](https://bits-ui.com).

## Development

Requirements: [Node.js](https://nodejs.org), [pnpm](https://pnpm.io)
and [Rust](https://rustup.rs).

```sh
pnpm install
pnpm tauri dev      # run the app with hot reload
pnpm tauri build    # build installers into src-tauri/target/release/bundle
pnpm check          # type-check the frontend
pnpm test           # sync tests
cd src-tauri && cargo test   # Rust unit tests
```

## Google Calendar setup

Google requires every app that reads your calendar to have its own OAuth
client. Create one once:

1. In [Google Cloud Console](https://console.cloud.google.com/projectcreate),
   create a project and enable the
   [Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com).
2. Under [Google Auth Platform](https://console.cloud.google.com/auth/overview),
   set up the consent screen with an **External** audience.
3. [Create an OAuth client](https://console.cloud.google.com/auth/clients) of
   type **Desktop app** and download its JSON.
4. [Publish the app](https://console.cloud.google.com/auth/audience) so
   sign-ins don't expire after 7 days (Google's "unverified app" warning is
   expected for personal use).
5. Save the JSON as `src-tauri/google_oauth_client.json` and rebuild. The file
   is gitignored and embedded at build time; a copy in the app's data folder
   overrides it.

Then open Settings (<kbd>⌘</kbd> <kbd>,</kbd>) and click **Connect**. The app
only asks for read-only access to calendar events.

## Where data lives

On macOS, in `~/Library/Application Support/pomodorable/`:

| File | Contents |
|---|---|
| `save.md` | Tasks (the path is set in `savefilepath.txt`) |
| `timer_state.json` | Timer state, timer settings and current task |
| `history.jsonl` | One line per finished pomodoro |
| `google_token.json` | Google sign-in (only readable by your user) |
| `calendar_seen.json` | Calendar events already turned into tasks |

## License

[MIT](LICENSE)
