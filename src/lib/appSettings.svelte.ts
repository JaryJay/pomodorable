import { invoke } from "@tauri-apps/api/core";

/** When the timer moves to the next phase by itself. */
export type AutoStart = "always" | "breaks" | "never";

export interface Settings {
	/** Show remaining time instead of elapsed time. */
	countdown: boolean;
	/** Start the timer as soon as the app opens. */
	startOnLaunch: boolean;
	autoStartNext: AutoStart;
	/** Notification sound: a macOS system sound name, or "none". */
	sound: string;
	/** Show the time left next to the menu bar icon. */
	showInMenuBar: boolean;
	/** Show the current pomodoro on Discord (off by default: task names become public). */
	discordPresence: boolean;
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
	sound: "Glass",
	showInMenuBar: true,
	discordPresence: false,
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

$effect.root(() => {
	$effect(() => {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
	});

	// The timer runs on the Rust side; keep its settings in sync.
	$effect(() => {
		invoke("timer_configure", {
			config: {
				pomodoroMinutes: settings.pomodoroMinutes,
				shortBreakMinutes: settings.shortBreakMinutes,
				longBreakMinutes: settings.longBreakMinutes,
				longBreakInterval: settings.longBreakInterval,
				startOnLaunch: settings.startOnLaunch,
				autoStartNext: settings.autoStartNext,
				sound: settings.sound,
				showInMenuBar: settings.showInMenuBar,
				discordPresence: settings.discordPresence,
			},
		}).catch(console.error);
	});
});
