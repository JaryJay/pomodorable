import { settings } from "./appSettings.svelte";

export const states = [
	{ name: "Pomodoro" },
	{ name: "Short break" },
	{ name: "Long Break" },
];

export const POMODORO = 0;
export const SHORT_BREAK = 1;
export const LONG_BREAK = 2;

/** Length of a phase in seconds, from the user's settings. */
export function phaseSeconds(state: number): number {
	const minutes = [
		settings.pomodoroMinutes,
		settings.shortBreakMinutes,
		settings.longBreakMinutes,
	][state];
	return Math.round(minutes * 60);
}
