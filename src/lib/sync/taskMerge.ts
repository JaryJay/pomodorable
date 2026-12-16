import type { Task } from "../tasks";

/**
 * How tasks sync, as plain functions (the engine in sync.svelte.ts does the I/O).
 *
 * Each device keeps a snapshot: for every task id, the row as the server last
 * had it, as far as this device knows (its content, and its position apart).
 * A task that differs from its snapshot was changed here and gets uploaded.
 * Rows from the server replace a task unless its content has changes of its
 * own still to upload (newest change wins, and those are newer). Deletions
 * win. Order is each task's position: its index in the list when last saved.
 *
 * Deletions made here are recorded as they happen (`deleted`), never inferred
 * from a task being missing: a list that's missing tasks (an older file, a
 * reload at the wrong moment, a reset) then gets them back from the server
 * instead of deleting them everywhere.
 */

/** A task as stored in the `tasks` table. */
export interface TaskRow {
	id: number;
	name: string;
	description: string;
	estimated_pomodoros: number | null;
	completed_pomodoros: number;
	done: boolean;
	position: number;
	calendar_event_id: string | null;
	calendar_event_name: string | null;
	calendar_event_url: string | null;
	deleted_at?: string | null;
	updated_at?: string;
}

/** Task id -> the row as the server last had it: content (see `rowKey`) and position. */
export type Snapshot = Record<string, { content: string; position: number }>;

export function toRow(task: Task, position: number): TaskRow {
	return {
		id: task.id,
		name: task.name,
		description: task.description ?? "",
		estimated_pomodoros: task.estimatedPomodoros ?? null,
		completed_pomodoros: task.completedPomodoros,
		done: task.done,
		position,
		calendar_event_id: task.calendarEventId ?? null,
		calendar_event_name: task.calendarEventName ?? null,
		calendar_event_url: task.calendarEventUrl ?? null,
	};
}

export function fromRow(row: TaskRow): Task {
	const task: Task = {
		id: Number(row.id),
		name: row.name,
		description: row.description ?? "",
		estimatedPomodoros: row.estimated_pomodoros,
		completedPomodoros: row.completed_pomodoros,
		done: row.done,
	};
	if (row.calendar_event_id) task.calendarEventId = row.calendar_event_id;
	if (row.calendar_event_name) task.calendarEventName = row.calendar_event_name;
	if (row.calendar_event_url) task.calendarEventUrl = row.calendar_event_url;
	return task;
}

/** A row's content (all but its position) as a string, the same however it was made. */
export function rowKey(row: TaskRow): string {
	return JSON.stringify([
		Number(row.id),
		row.name,
		row.description ?? "",
		row.estimated_pomodoros ?? null,
		row.completed_pomodoros,
		row.done,
		row.calendar_event_id ?? null,
		row.calendar_event_name ?? null,
		row.calendar_event_url ?? null,
	]);
}

/** What to upload: changed or new rows, and the ids deleted here. */
export function localChanges(
	tasks: Task[],
	snapshot: Snapshot,
	deleted: ReadonlySet<number>,
): { upserts: TaskRow[]; deletes: number[] } {
	const upserts: TaskRow[] = [];
	const present = new Set<string>();
	tasks.forEach((task, i) => {
		const row = toRow(task, i);
		present.add(String(task.id));
		const known = snapshot[task.id];
		if (known?.content !== rowKey(row) || known.position !== i) upserts.push(row);
	});
	const deletes = [...deleted].filter((id) => !present.has(String(id)));
	return { upserts, deletes };
}

/** The snapshot once uploading those changes has succeeded. */
export function afterUpload(snapshot: Snapshot, upserts: TaskRow[], deletes: number[]): Snapshot {
	const next = { ...snapshot };
	for (const row of upserts) next[row.id] = { content: rowKey(row), position: row.position };
	for (const id of deletes) delete next[id];
	return next;
}

/**
 * Applies rows from the server. `deleted` are tasks deleted here whose deletion
 * is still to upload. Returns the new task list and snapshot, and whether the
 * list changed.
 */
export function mergeRemote(
	tasks: Task[],
	snapshot: Snapshot,
	rows: TaskRow[],
	deleted: ReadonlySet<number> = new Set(),
): { tasks: Task[]; snapshot: Snapshot; changed: boolean } {
	const next = { ...snapshot };
	// Position of each task: its index here, or the server's for rows taken from it.
	const entries = new Map<number, { task: Task; position: number }>(
		tasks.map((task, i) => [task.id, { task, position: i }]),
	);
	let changed = false;

	for (const row of rows) {
		const id = Number(row.id);
		const local = entries.get(id);
		const known = next[id];

		if (row.deleted_at) {
			// Deleted on another device: that wins.
			if (local) {
				entries.delete(id);
				changed = true;
			}
			delete next[id];
			continue;
		}

		const remote = { content: rowKey(row), position: Number(row.position) };
		if (!local) {
			// New from another device (or missing here), unless deleted here and that's still to upload.
			if (!deleted.has(id)) {
				entries.set(id, { task: fromRow(row), position: remote.position });
				next[id] = remote;
				changed = true;
			}
			continue;
		}

		const localContent = rowKey(toRow(local.task, local.position));
		if (localContent === remote.content || known?.content === localContent) {
			// Same, or no edits of our own to upload: take theirs, position included.
			if (localContent !== remote.content) {
				local.task = fromRow(row);
				changed = true;
			}
			local.position = remote.position;
			next[id] = remote;
		}
		// Otherwise our own newer edit wins and gets uploaded.
	}

	let merged = [...entries.values()]
		.sort((a, b) => a.position - b.position || a.task.id - b.task.id)
		.map((e) => e.task);

	// Two devices can each make a task for the same calendar event: keep the older one.
	const byEvent = new Map<string, Task>();
	const duplicates = new Set<number>();
	for (const task of merged) {
		if (!task.calendarEventId) continue;
		const other = byEvent.get(task.calendarEventId);
		if (!other) byEvent.set(task.calendarEventId, task);
		else duplicates.add(Math.max(task.id, other.id));
	}
	if (duplicates.size) {
		merged = merged.filter((t) => !duplicates.has(t.id));
		changed = true;
	}

	if (!changed && merged.some((t, i) => t !== tasks[i])) changed = true;
	return { tasks: merged, snapshot: next, changed };
}
