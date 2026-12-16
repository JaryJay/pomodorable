import { invoke } from "@tauri-apps/api/core";

/** When the timer moves to the next phase by itself. */
export type AutoStart = "always" | "breaks" | "never";

export interface Settings {
	/** Show remaining time instead of elapsed time. */
	countdown: boolean;
	/** Start the timer as soon as the app opens. */
	startOnLaunch: boolean;
	autoStartNext: AutoStart;
	/** Notification sound: a system sound name (see list_notification_sounds), or "none". */
	sound: string;
	/** How loud the sound plays: 1 is normal, up to 3. */
	soundVolume: number;
	/** Show the time left next to the menu bar icon. */
	showInMenuBar: boolean;
	/** Show the current pomodoro on Discord (off by default: task names become public). */
	discordPresence: boolean;
	/** When a pomodoro's time is up, keep counting until "Take break". */
	allowOvertime: boolean;
	/** The most overtime before a pomodoro ends by itself; null: twice the pomodoro. */
	maxOvertimeMinutes: number | null;
	/** Accent palette and background, from the shop (see rewards.svelte.ts). */
	theme: string;
	background: string;
	/** Phase lengths, in minutes. */
	pomodoroMinutes: number;
	shortBreakMinutes: number;
	longBreakMinutes: number;
	/** A long break comes after every this many pomodoros. */
	longBreakInterval: number;
}

const STORAGE_KEY = "pomodorable.settings";

const defaults: Settings = {
	countdown: true,
	startOnLaunch: false,
	autoStartNext: "breaks",
	sound: "Pomodorable Marimba",
	soundVolume: 1,
	showInMenuBar: true,
	discordPresence: false,
	allowOvertime: false,
	maxOvertimeMinutes: null,
	theme: "indigo",
	background: "photo",
	pomodoroMinutes: 25,
	shortBreakMinutes: 6.5,
	longBreakMinutes: 12,
	longBreakInterval: 4,
};

function load(): Settings {
	try {
		return { ...defaults, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") };
	} catch {
		return { ...defaults };
	}
}

/** App settings, persisted to localStorage whenever they change. */
export const settings: Settings = $state(load());

/**
 * False until settings are known. If localStorage is empty (first run, or the
 * webview's storage was reset), the timer settings saved on the Rust side are
 * restored first, so defaults never overwrite them.
 */
let ready = $state(localStorage.getItem(STORAGE_KEY) !== null);
if (!ready) {
	invoke<Partial<Settings>>("timer_get_config")
		.then((saved) => Object.assign(settings, saved))
		.catch(console.error)
		.finally(() => (ready = true));
}

$effect.root(() => {
	$effect(() => {
		if (!ready) return;
		localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
	});

	// The timer runs on the Rust side; keep its settings in sync.
	$effect(() => {
		if (!ready) return;
		invoke("timer_configure", {
			config: {
				pomodoroMinutes: settings.pomodoroMinutes,
				shortBreakMinutes: settings.shortBreakMinutes,
				longBreakMinutes: settings.longBreakMinutes,
				longBreakInterval: settings.longBreakInterval,
				startOnLaunch: settings.startOnLaunch,
				autoStartNext: settings.autoStartNext,
				sound: settings.sound,
				soundVolume: settings.soundVolume,
				showInMenuBar: settings.showInMenuBar,
				discordPresence: settings.discordPresence,
				allowOvertime: settings.allowOvertime,
				maxOvertimeMinutes: settings.maxOvertimeMinutes,
			},
		}).catch(console.error);
	});
});
