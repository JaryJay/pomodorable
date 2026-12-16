import type { Task } from "../tasks";
import type { Tables } from "./database.types";

/**
 * How tasks sync, as plain functions (the engine in sync.svelte.ts does the I/O).
 *
 * Each device keeps a snapshot: for every task id, the row as the server last
 * had it, as far as this device knows (its content, and its position apart).
 * A task that differs from its snapshot was changed here and gets uploaded.
 * Rows from the server replace a task's content unless it has changes of its
 * own still to upload (newest change wins, and those are newer), and likewise
 * its position. Deletions win.
 *
 * Order: each task has a position, a number that only has to sort right.
 * Moving a task gives it a position between its new neighbors and leaves the
 * rest alone, so a move uploads one row and two devices' moves combine
 * (see `assignPositions`).
 *
 * Deletions made here are recorded as they happen (`deleted`), never inferred
 * from a task being missing: a list that's missing tasks (an older file, a
 * reload at the wrong moment, a reset) then gets them back from the server
 * instead of deleting them everywhere.
 */

/** A task as stored in the `tasks` table, less what the server fills in. */
export type TaskRow = Omit<Tables<"tasks">, "user_id" | "updated_at" | "deleted_at"> & {
	deleted_at?: string | null;
};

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
/** The pomodoro count in a snapshot's content (see rowKey). */
const pomodorosIn = (content: string): number => JSON.parse(content)[4];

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
	const positions = assignPositions(tasks.map((t) => snapshot[t.id]?.position));
	tasks.forEach((task, i) => {
		const row = toRow(task, positions[i]);
		present.add(String(task.id));
		const known = snapshot[task.id];
		if (known?.content !== rowKey(row) || known.position !== row.position) upserts.push(row);
	});
	const deletes = [...deleted].filter((id) => !present.has(String(id)));
	return { upserts, deletes };
}

/**
 * Signing in: the account's tasks, then the ones on this device after them.
 * A signed-out device only has tasks made while signed out (signing out clears
 * the account's), so they all join the account; calendar tasks the account
 * already has aren't added twice.
 */
export function appendToAccount(tasks: Task[], rows: TaskRow[]): { tasks: Task[]; snapshot: Snapshot } {
	const live = rows
		.filter((r) => !r.deleted_at)
		.sort((a, b) => a.position - b.position || a.id - b.id);
	const snapshot: Snapshot = Object.fromEntries(
		live.map((r) => [r.id, { content: rowKey(r), position: r.position }]),
	);
	const account = live.map(fromRow);
	const ids = new Set(account.map((t) => t.id));
	const byEvent = new Map(account.filter((t) => t.calendarEventId).map((t) => [t.calendarEventId!, t]));
	const local: Task[] = [];
	for (const task of tasks) {
		if (ids.has(task.id)) continue;
		const same = task.calendarEventId ? byEvent.get(task.calendarEventId) : undefined;
		// The account already has this calendar event's task: add the pomodoros
		// done here to it (this differs from the snapshot, so it uploads).
		if (same) same.completedPomodoros += task.completedPomodoros;
		else local.push(task);
	}
	return { tasks: [...account, ...local], snapshot };
}

/**
 * Positions for a list in order, given the positions its tasks had (none for
 * new ones). The most tasks that are still in order keep theirs; the others
 * (moved or new) get one between their neighbors.
 */
export function assignPositions(known: (number | undefined)[]): number[] {
	// The longest run (not necessarily adjacent) of known positions in increasing order.
	const n = known.length;
	const length = new Array<number>(n).fill(0);
	const previous = new Array<number>(n).fill(-1);
	let end = -1;
	for (let i = 0; i < n; i++) {
		const p = known[i];
		if (p === undefined) continue;
		length[i] = 1;
		for (let j = 0; j < i; j++) {
			const q = known[j];
			if (q !== undefined && q < p && length[j] + 1 > length[i]) {
				length[i] = length[j] + 1;
				previous[i] = j;
			}
		}
		if (end === -1 || length[i] > length[end]) end = i;
	}
	const positions: (number | undefined)[] = new Array(n).fill(undefined);
	for (let i = end; i !== -1; i = previous[i]) positions[i] = known[i];

	// Spread each gap's tasks evenly between the positions around it.
	for (let i = 0; i < n; ) {
		if (positions[i] !== undefined) {
			i++;
			continue;
		}
		let j = i;
		while (j < n && positions[j] === undefined) j++;
		const count = j - i;
		const before = positions[i - 1];
		const after = positions[j];
		const low = before ?? (after !== undefined ? after - count - 1 : -1);
		const high = after ?? low + count + 1;
		for (let k = 0; k < count; k++) positions[i + k] = low + ((high - low) * (k + 1)) / (count + 1);
		i = j;
	}
	return positions as number[];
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
 * is still to upload. Returns the new task list and snapshot, whether the list
 * changed, and duplicates it dropped (to delete everywhere).
 */
export function mergeRemote(
	tasks: Task[],
	snapshot: Snapshot,
	rows: TaskRow[],
	deleted: ReadonlySet<number> = new Set(),
): { tasks: Task[]; snapshot: Snapshot; changed: boolean; dropped: number[] } {
	const next = { ...snapshot };
	// Each task's position here: the server's, or a new one for tasks moved or added here.
	const positions = assignPositions(tasks.map((t) => snapshot[t.id]?.position));
	const entries = new Map<number, { task: Task; position: number }>(
		tasks.map((task, i) => [task.id, { task, position: positions[i] }]),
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

		// Take theirs, unless this device has a change of its own still to
		// upload, which is newer. That's decided for content and position apart,
		// so an edit there and a move here both survive.
		// (A task with no snapshot was never synced: this device's version counts as an edit.)
		const localContent = rowKey(toRow(local.task, local.position));
		const editedHere = known?.content !== localContent;
		if (localContent !== remote.content && !editedHere) {
			local.task = fromRow(row);
			changed = true;
		} else if (editedHere && known && remote.content !== known.content) {
			// Changed on both. Pomodoros done on each count: add the server's
			// new ones to this device's version, which then uploads.
			const theirs = row.completed_pomodoros - pomodorosIn(known.content);
			if (theirs !== 0) {
				local.task = { ...local.task, completedPomodoros: local.task.completedPomodoros + theirs };
				changed = true;
			}
		}
		const movedHere = known !== undefined && known.position !== local.position;
		if (!movedHere) local.position = remote.position;
		// The snapshot is what the server has; whatever differs is still to upload.
		next[id] = remote;
	}

	let merged = [...entries.values()]
		.sort((a, b) => a.position - b.position || a.task.id - b.task.id)
		.map((e) => e.task);

	// Two devices can each make a task for the same calendar event: keep the
	// older one (the same choice on every device), with the other's pomodoros
	// added to it, and delete the other everywhere.
	const kept = new Map<string, Task>();
	const dropped: number[] = [];
	for (const task of merged) {
		if (!task.calendarEventId) continue;
		const other = kept.get(task.calendarEventId);
		if (!other) {
			kept.set(task.calendarEventId, task);
			continue;
		}
		const [older, newer] = task.id < other.id ? [task, other] : [other, task];
		kept.set(task.calendarEventId, {
			...older,
			completedPomodoros: older.completedPomodoros + newer.completedPomodoros,
		});
		dropped.push(newer.id);
	}
	if (dropped.length) {
		merged = merged
			.filter((t) => !dropped.includes(t.id))
			.map((t) => (t.calendarEventId ? kept.get(t.calendarEventId)! : t));
		changed = true;
	}

	if (!changed && merged.some((t, i) => t !== tasks[i])) changed = true;
	return { tasks: merged, snapshot: next, changed, dropped };
}
