import { invoke } from "@tauri-apps/api/core";

/** A finished pomodoro, as logged by the Rust side (src-tauri/src/history.rs). */
export interface HistoryEntry {
	/** The pomodoro's id (made up from completedAt for old entries). */
	id: string;
	startedAt?: string | null;
	completedAt: string;
	durationMs: number;
	overtimeMs?: number;
	taskId: number | null;
	taskName: string | null;
}

export interface DayStats {
	date: Date;
	pomodoros: number;
	focusMs: number;
}

export interface TaskStats {
	name: string;
	pomodoros: number;
	focusMs: number;
}

export interface Stats {
	today: DayStats;
	/** The last 7 days, oldest first, ending today. */
	week: DayStats[];
	weekPomodoros: number;
	weekFocusMs: number;
	/** Tasks with the most pomodoros in the last 7 days. */
	topTasks: TaskStats[];
	allTimePomodoros: number;
}

/** The pomodoros of the profile in use, or of the one named. */
export const getHistory = (profile?: string) => invoke<HistoryEntry[]>("get_history", { profile });

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** Aggregates history by local day, for the 7 days ending on `now`. */
export function computeStats(history: HistoryEntry[], now = new Date(), topTaskCount = 5): Stats {
	const today = startOfDay(now);
	const week: DayStats[] = Array.from({ length: 7 }, (_, i) => ({
		date: new Date(today.getFullYear(), today.getMonth(), today.getDate() - (6 - i)),
		pomodoros: 0,
		focusMs: 0,
	}));
	const byDay = new Map(week.map((d) => [dayKey(d.date), d]));
	const tasks = new Map<string, TaskStats>();

	for (const entry of history) {
		const day = byDay.get(dayKey(new Date(entry.completedAt)));
		if (!day) continue;
		day.pomodoros++;
		day.focusMs += entry.durationMs;

		// Group by task ID; the name shown is the most recent one.
		const key = entry.taskId === null ? "none" : String(entry.taskId);
		const task = tasks.get(key) ?? { name: "", pomodoros: 0, focusMs: 0 };
		task.name = entry.taskName ?? "No task selected";
		task.pomodoros++;
		task.focusMs += entry.durationMs;
		tasks.set(key, task);
	}

	return {
		today: week[6],
		week,
		weekPomodoros: week.reduce((sum, d) => sum + d.pomodoros, 0),
		weekFocusMs: week.reduce((sum, d) => sum + d.focusMs, 0),
		topTasks: [...tasks.values()].sort((a, b) => b.pomodoros - a.pomodoros).slice(0, topTaskCount),
		allTimePomodoros: history.length,
	};
}

/** "2h 30m", "45m", "0m". */
export function formatDuration(ms: number): string {
	const minutes = Math.round(ms / 60_000);
	const h = Math.floor(minutes / 60);
	const m = minutes % 60;
	return h > 0 ? (m > 0 ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}
