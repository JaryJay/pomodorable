import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { settings } from "./appSettings.svelte";
import { getHistory } from "./stats";
import { clock } from "./sync/device";
import {
	Replica,
	TASK,
	addCalendarTask,
	calendarTaskId,
	readTasks,
	seedTasks,
	stable,
	writeTasks,
	type ReplicaState,
	type SyncRecord,
} from "./sync/replica";
import { type CalendarChange, type Task } from "./tasks";

/** The profile used while signed out (see profile.rs). */
export const LOCAL = "local";

/** A profile's saved sync data: its records, and how far it has synced. */
interface ProfileFile {
	replica: ReplicaState;
	/** The account's changes up to this number are in. */
	cursor: number;
	/** Pomodoros the account is known to have. */
	uploaded: string[];
}

/** A profile's data, loaded. */
export interface ProfileData {
	replica: Replica;
	cursor: number;
	uploaded: Set<string>;
}

/** Pomodoros in history per task. */
async function countPomodoros(profile: string): Promise<Map<number, number>> {
	const counts = new Map<number, number>();
	for (const entry of await getHistory(profile)) {
		if (entry.taskId !== null) counts.set(entry.taskId, (counts.get(entry.taskId) ?? 0) + 1);
	}
	return counts;
}

/**
 * Loads a profile's data. The first time, the profile in use takes in the
 * task file from before records.
 */
export async function loadProfile(profile: string): Promise<ProfileData> {
	const text = await invoke<string | null>("load_records", { profile });
	if (text) {
		const file: ProfileFile = JSON.parse(text);
		return { replica: new Replica(clock, file.replica), cursor: file.cursor ?? 0, uploaded: new Set(file.uploaded) };
	}
	const replica = new Replica(clock);
	if (profile === (await invoke<string>("profile_get"))) {
		const legacy = await invoke<string | null>("take_legacy_tasks");
		if (legacy) {
			const data = JSON.parse(legacy || "[]");
			const tasks: Task[] = Array.isArray(data) ? data : (data.tasks ?? []);
			seedTasks(replica, tasks, await countPomodoros(profile));
		}
	}
	return { replica, cursor: 0, uploaded: new Set() };
}

const writes = new Map<string, Promise<unknown>>();

/** Saves a profile's data. Saves of one profile go to disk one at a time, in order. */
export function saveProfile(profile: string, data: ProfileData): Promise<void> {
	const file: ProfileFile = { replica: data.replica.toJSON(), cursor: data.cursor, uploaded: [...data.uploaded] };
	const text = JSON.stringify(file);
	const written = (writes.get(profile) ?? Promise.resolve()).then(() =>
		invoke<void>("save_records", { profile, data: text }),
	);
	writes.set(profile, written.catch(console.error));
	return written;
}

/** Deletes a profile's folder, once its saves under way are done (they'd make it again). */
export async function removeProfile(profile: string): Promise<void> {
	await writes.get(profile);
	await invoke("profile_remove", { name: profile });
}

/**
 * The task list of the profile in use (see profile.rs): what's in it, saving
 * it, and the changes that come from outside the list itself (calendar events,
 * finished pomodoros, other devices). The top task is the current one:
 * finished pomodoros count toward it.
 *
 * The list is read from synced records (see sync/replica.ts), and edits to it
 * are written back to them on save. A task's pomodoro count is worked out
 * from history, so a pomodoro counts once however many devices report it.
 */
class TaskStore {
	tasks: Task[] = $state([]);
	/** The profile shown: "local" or a user id. Null until loaded. */
	profile: string | null = $state(null);
	/** Its sync data. Replaced when the profile changes. */
	data: ProfileData = { replica: new Replica(clock), cursor: 0, uploaded: new Set() };
	/** Called after this device's own changes are saved (sync uploads them). */
	onLocalChange: (() => void) | null = null;
	/** Resolves once the first profile is loaded. */
	readonly ready: Promise<void>;

	#loaded!: () => void;
	#counts = new Map<number, number>();

	constructor() {
		this.ready = new Promise((resolve) => (this.#loaded = resolve));
	}

	/** Saves this device's own changes to the list: edits, moves, new and deleted tasks. */
	save(): Promise<void> {
		if (this.profile === null) return Promise.resolve();
		const changed = writeTasks(this.data.replica, $state.snapshot(this.tasks));
		this.#show();
		if (!changed) return Promise.resolve();
		return this.#changedHere();
	}

	/**
	 * Takes in records from the account, if `profile` is still the one in use.
	 * Edits not saved yet count first. Returns the kinds of record that
	 * changed, or null if the profile has changed.
	 */
	merge(profile: string, records: SyncRecord[]): Set<string> | null {
		return this.change(profile, (replica) => replica.merge(records));
	}

	/**
	 * Changes the records from outside the list: what's on screen is saved
	 * first, so it isn't lost, and shown again after, so it isn't saved over
	 * the change. Null if `profile` isn't the one in use.
	 */
	change<T>(profile: string, edit: (replica: Replica) => T): T | null {
		if (profile !== this.profile) return null;
		if (writeTasks(this.data.replica, $state.snapshot(this.tasks))) this.onLocalChange?.();
		const result = edit(this.data.replica);
		this.#show();
		return result;
	}

	/** Saves the profile's data as it is. */
	persist(): Promise<void> {
		if (this.profile === null) return Promise.resolve();
		reportLinkedEvents($state.snapshot(this.tasks));
		return saveProfile(this.profile, this.data);
	}

	/** Switches to a profile and shows its data. */
	async use(profile: string) {
		if (profile !== (await invoke<string>("profile_get"))) await invoke("profile_set", { name: profile });
		const data = await loadProfile(profile);
		const counts = await countPomodoros(profile);
		this.profile = profile;
		this.data = data;
		this.#counts = counts;
		this.tasks = readTasks(data.replica, counts);
		await this.persist();
	}

	/** Loads the profile in use and starts following calendar events and pomodoros. Returns a stop function. */
	start(): () => void {
		const stops: (() => void)[] = [];
		let stopped = false;
		(async () => {
			await this.use(await invoke<string>("profile_get"));
			this.#loaded();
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
				listen("pomodoro-completed", () => this.#recount()),
				listen("history-changed", () => this.#recount()),
			])) {
				if (stopped) stop();
				else stops.push(stop);
			}
			if (stopped) return;
			await this.#pullCalendarChanges();
		})().catch(console.error);

		return () => {
			stopped = true;
			stops.forEach((stop) => stop());
		};
	}

	/** Shows the list the records describe, if it differs from what's shown. */
	#show() {
		const next = readTasks(this.data.replica, this.#counts);
		if (stable(next) !== stable($state.snapshot(this.tasks))) this.tasks = next;
	}

	#changedHere(): Promise<void> {
		const saved = this.persist();
		this.onLocalChange?.();
		return saved;
	}

	/** Recounts pomodoros from history and shows the list again. */
	refresh(): Promise<void> {
		return this.#recount();
	}

	/** Pomodoro counts come from history: recount when it changes. */
	async #recount() {
		const profile = this.profile;
		if (profile === null) return;
		const counts = await countPomodoros(profile);
		if (profile !== this.profile) return;
		this.#counts = counts;
		// Keep what's been done to the list since it was last saved (a task
		// just added, say): the list is about to be read again.
		if (writeTasks(this.data.replica, $state.snapshot(this.tasks))) this.#changedHere();
		this.#show();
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
		if (changes.length === 0 || this.profile === null) return;

		const replica = this.data.replica;
		writeTasks(replica, $state.snapshot(this.tasks)); // edits not saved yet count first
		const forEvent = (eventId: string) =>
			replica.all(TASK).find((r) => r.fields.calendarEventId?.v === eventId && r.fields.deleted?.v !== true);
		for (const change of changes) {
			const record = forEvent(change.eventId);
			switch (change.kind) {
				case "created": {
					// Made before (maybe on another device, maybe deleted since): leave it.
					if (replica.all(TASK).some((r) => r.fields.calendarEventId?.v === change.eventId)) break;
					addCalendarTask(replica, {
						id: calendarTaskId(change.eventId),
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
				}
				case "renamed": {
					if (!record) break;
					const name = record.fields.name?.v;
					const linkedName = record.fields.calendarEventName?.v ?? name;
					// Keep names the user changed themselves.
					replica.set(TASK, record.id, {
						...(name === linkedName ? { name: change.name } : {}),
						calendarEventName: change.name,
					});
					break;
				}
				case "deleted":
					if (record) replica.set(TASK, record.id, { deleted: true });
					break;
			}
		}
		this.#show();
		await this.#changedHere();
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
