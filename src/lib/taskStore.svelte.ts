import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { settings } from "./appSettings.svelte";
import { newTaskId, type CalendarChange, type Task } from "./tasks";
import type { PomodoroCompleted } from "./timer";
import type { Snapshot } from "./sync/taskMerge";

/**
 * What sync remembers about the tasks. It's saved in the same file as the
 * tasks, in the same write, so the two can never disagree.
 */
export interface TaskSyncState {
	/** The account the tasks belong to; null for tasks made while signed out. */
	userId: string | null;
	/** Each task as the server last had it, as far as this device knows. */
	synced: Snapshot;
	/** Tasks deleted on this device whose deletion hasn't reached the server yet. */
	deleted: number[];
}

/** The save file. Older versions saved the task list alone. */
interface SaveFile {
	tasks: Task[];
	sync: TaskSyncState;
}

const emptySync = (userId: string | null): TaskSyncState => ({ userId, synced: {}, deleted: [] });

function parseSaveFile(text: string): SaveFile {
	const data = JSON.parse(text || "[]");
	if (Array.isArray(data)) return { tasks: data, sync: emptySync(null) };
	return { tasks: data.tasks ?? [], sync: data.sync ?? emptySync(null) };
}

/**
 * The task list: what's in it, saving it, and the changes that come from
 * outside the list itself (calendar events, finished pomodoros, other devices).
 * The top task is the current one: finished pomodoros count toward it.
 */
class TaskStore {
	tasks: Task[] = $state([]);
	/** The sync state that goes with `tasks`. Replace it with `applySync`. */
	sync: TaskSyncState = emptySync(null);
	/** Called after each save of this device's own changes (sync uploads them). */
	onLocalChange: (() => void) | null = null;
	/** Resolves once the saved tasks are loaded. */
	readonly ready: Promise<void>;

	#loaded!: () => void;
	/** Ids as last saved, to see which tasks a save removes. */
	#savedIds = new Set<number>();
	/** Writes go to disk one at a time, in order. */
	#writes: Promise<unknown> = Promise.resolve();

	constructor() {
		this.ready = new Promise((resolve) => (this.#loaded = resolve));
	}

	/**
	 * Saves this device's own changes. Tasks no longer in the list are recorded
	 * as deleted here, for sync to delete everywhere; a task that comes back
	 * (an undo) isn't deleted after all.
	 */
	save(): Promise<void> {
		const ids = new Set(this.tasks.map((t) => t.id));
		const removed = [...this.#savedIds].filter((id) => !ids.has(id));
		const deleted = [...new Set([...this.sync.deleted, ...removed])].filter((id) => !ids.has(id));
		this.sync = { ...this.sync, deleted };
		const saved = this.#write();
		this.onLocalChange?.();
		return saved;
	}

	/**
	 * Saves new sync state, and the task list sync merged other devices'
	 * changes into, if any. Nothing here counts as this device's change.
	 */
	applySync(sync: TaskSyncState, tasks?: Task[]): Promise<void> {
		if (tasks) this.tasks = tasks;
		this.sync = sync;
		return this.#write();
	}

	/** Ties the sync state to an account. Another account starts over. */
	useAccount(userId: string): Promise<void> {
		if (this.sync.userId === userId) return Promise.resolve();
		return this.applySync(emptySync(userId));
	}

	/** Empties the list and forgets the account (signing out: the tasks are the account's). */
	clear(): Promise<void> {
		return this.applySync(emptySync(null), []);
	}

	/** Loads the saved tasks and starts following calendar events and pomodoros. Returns a stop function. */
	start(): () => void {
		const stops: (() => void)[] = [];
		let stopped = false;
		(async () => {
			await this.#load();
			stops.push(
				$effect.root(() => {
					// Tell the timer which task pomodoros count toward (also used for history).
					$effect(() => {
						const top = this.tasks[0];
						const task = top ? { id: top.id, name: top.name } : null;
						invoke("timer_set_current_task", { task }).catch(console.error);
					});
				}),
			);
			// Listen before the first pull so no queued calendar change is missed.
			for (const stop of await Promise.all([
				listen("calendar-tasks-pending", () => this.#pullCalendarChanges()),
				listen<PomodoroCompleted>("pomodoro-completed", (event) => this.#credit(event.payload)),
			])) {
				if (stopped) stop();
				else stops.push(stop);
			}
			if (stopped) return;
			reportLinkedEvents(this.tasks);
			await this.#pullCalendarChanges();
		})().catch(console.error);

		return () => {
			stopped = true;
			stops.forEach((stop) => stop());
		};
	}

	async #load() {
		try {
			const file = parseSaveFile(await invoke<string>("load_tasks"));
			this.tasks = file.tasks;
			this.sync = file.sync;
		} catch (error) {
			console.error(error);
		}
		this.#savedIds = new Set(this.tasks.map((t) => t.id));
		this.#loaded();
	}

	#write(): Promise<void> {
		const tasks = $state.snapshot(this.tasks);
		const file: SaveFile = { tasks, sync: this.sync };
		this.#savedIds = new Set(tasks.map((t) => t.id));
		reportLinkedEvents(tasks);
		const written = this.#writes.then(() => invoke<void>("save_data", { data: JSON.stringify(file) }));
		this.#writes = written.catch(console.error);
		return written;
	}

	/** Counts a finished pomodoro toward the task it ran for. */
	#credit(completed: PomodoroCompleted) {
		const task = this.tasks.find((t) => t.id === completed.taskId);
		if (!task) return;
		task.completedPomodoros++;
		this.save();
	}

	/** Applies changes the Rust side queued from Google Calendar. */
	async #pullCalendarChanges() {
		let changes: CalendarChange[];
		try {
			changes = await invoke<CalendarChange[]>("take_calendar_changes");
		} catch (error) {
			console.error(error);
			return;
		}
		if (changes.length === 0) return;

		changes.forEach((change, i) => {
			const task = this.tasks.find((t) => t.calendarEventId === change.eventId);
			switch (change.kind) {
				case "created":
					if (task) return;
					this.tasks.push({
						id: newTaskId() + i,
						name: change.name,
						description: change.notes,
						estimatedPomodoros: estimateFromRemaining(change.start, change.end),
						completedPomodoros: 0,
						done: false,
						calendarEventId: change.eventId,
						calendarEventName: change.name,
						calendarEventUrl: change.url ?? undefined,
					});
					break;
				case "renamed":
					if (!task) return;
					// Keep names the user changed themselves.
					if (task.name === (task.calendarEventName ?? task.name)) task.name = change.name;
					task.calendarEventName = change.name;
					break;
				case "deleted":
					if (!task) return;
					this.tasks = this.tasks.filter((t) => t !== task);
					break;
			}
		});
		this.save();
	}
}

export const taskStore = new TaskStore();

/** Tells the Rust side which calendar events have tasks, so it can follow renames and deletes. */
function reportLinkedEvents(tasks: Task[]) {
	const events = Object.fromEntries(
		tasks.filter((t) => t.calendarEventId).map((t) => [t.calendarEventId, t.calendarEventName ?? t.name]),
	);
	invoke("set_linked_calendar_events", { events }).catch(console.error);
}

/**
 * Pomodoros that fit in the time left in an event (all of it if it hasn't
 * started), counting pomodoro time only, no breaks. At least 1.
 */
function estimateFromRemaining(start: string, end: string): number {
	const minutes = (Date.parse(end) - Math.max(Date.parse(start), Date.now())) / 60_000;
	return Math.max(1, Math.ceil(minutes / settings.pomodoroMinutes));
}
