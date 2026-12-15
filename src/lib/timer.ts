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
	/** Negative in overtime. */
	remainingMs: number;
	durationMs: number;
	currentTaskId: number | null;
	/** Whether this phase may run past its end (a pomodoro with overtime on). */
	overtimeAllowed: boolean;
}

/** Sent by the Rust side when a pomodoro runs to completion. */
export interface PomodoroCompleted {
	id: string;
	taskId: number | null;
	taskName: string | null;
	startedAt: string | null;
	completedAt: string;
	/** Focused time, overtime included. */
	durationMs: number;
	overtimeMs: number;
}

export const getTimer = () => invoke<TimerSnapshot>("timer_get");
export const toggleTimer = () => invoke("timer_toggle");
export const setPhase = (phase: Phase) => invoke("timer_set_phase", { phase });
export const skipPhase = () => invoke("timer_skip");

/** Milliseconds left in the phase right now; negative in overtime. */
export function remainingMs(snapshot: TimerSnapshot, now = Date.now()): number {
	if (!snapshot.running || snapshot.endsAt === null) return snapshot.remainingMs;
	// `now` can be a moment older than the snapshot (it's redrawn every 250 ms), which
	// right after starting would put the time left above the full length: "25:01".
	const remaining = Math.min(snapshot.endsAt - now, snapshot.durationMs);
	return snapshot.overtimeAllowed ? remaining : Math.max(0, remaining);
}

/** "mm:ss" for a number of whole seconds. */
export function formatClock(totalSeconds: number): string {
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
