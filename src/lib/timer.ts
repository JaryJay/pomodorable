import { invoke } from "@tauri-apps/api/core";

/** Timer phases, as the Rust side names them. */
export type Phase = "pomodoro" | "shortBreak" | "longBreak";

export const phases: { id: Phase; name: string }[] = [
	{ id: "pomodoro", name: "Pomodoro" },
	{ id: "shortBreak", name: "Short break" },
	{ id: "longBreak", name: "Long Break" },
];

/** The timer as the Rust side reports it (see src-tauri/src/timer.rs). */
export interface TimerSnapshot {
	phase: Phase;
	pomodoroNumber: number;
	running: boolean;
	/** Epoch milliseconds when the phase ends, while running. */
	endsAt: number | null;
	remainingMs: number;
	durationMs: number;
	currentTaskId: number | null;
}

/** Sent by the Rust side when a pomodoro runs to completion. */
export interface PomodoroCompleted {
	taskId: number | null;
	taskName: string | null;
	completedAt: string;
	durationMs: number;
}

export const getTimer = () => invoke<TimerSnapshot>("timer_get");
export const toggleTimer = () => invoke("timer_toggle");
export const setPhase = (phase: Phase) => invoke("timer_set_phase", { phase });
export const skipPhase = () => invoke("timer_skip");

/** Milliseconds left in the phase right now. */
export function remainingMs(snapshot: TimerSnapshot, now = Date.now()): number {
	return snapshot.running && snapshot.endsAt !== null
		? Math.max(0, snapshot.endsAt - now)
		: snapshot.remainingMs;
}
