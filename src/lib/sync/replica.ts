/**
 * Synced data as records whose fields each remember when they last changed.
 * Merging keeps, field by field, the value with the newer stamp. That rule
 * doesn't care about order, repeats or retries: every device (and the
 * server, which merges the same way) that has seen the same edits holds the
 * same data.
 *
 * Pure: no Svelte, Tauri or network here, so it can be tested on its own.
 */

import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import type { Task } from "../tasks";
import { Clock, ZERO_STAMP, type Stamp } from "./hlc";

export type Value = string | number | boolean | null | Value[] | { [key: string]: Value };
export type Field = { v: Value; t: Stamp };
export type Fields = Record<string, Field>;
export interface SyncRecord {
	kind: string;
	id: string;
	fields: Fields;
}
/** What's saved on disk. */
export interface ReplicaState {
	records: SyncRecord[];
	/** Records with edits the server hasn't confirmed. */
	pending: string[];
}

/** JSON with object keys sorted, so equal values give equal strings. */
export function stable(value: unknown): string {
	return JSON.stringify(value, (_, v) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
			: v,
	);
}

/**
 * Whether `incoming` beats `current`: the newer stamp. (Equal stamps come
 * from the same edit, so hold the same value; the larger value wins anyway,
 * so even a broken device can't make two copies disagree.)
 */
export function wins(incoming: Field, current: Field | undefined): boolean {
	if (!current) return true;
	if (incoming.t !== current.t) return incoming.t > current.t;
	return compareBytes(pgText(incoming.v), pgText(current.v)) > 0;
}

const utf8 = new TextEncoder();

/** Compares strings by their UTF-8 bytes, as Postgres's "C" collation does. */
function compareBytes(a: string, b: string): number {
	const x = utf8.encode(a);
	const y = utf8.encode(b);
	for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
	return x.length - y.length;
}

/**
 * A value as Postgres writes jsonb as text, so a tie between equal stamps
 * goes the same way here as on the server: object keys shortest first (then
 * by bytes), with a space after each ':' and ','.
 */
export function pgText(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(pgText).join(", ")}]`;
	if (value && typeof value === "object") {
		const entries = Object.entries(value)
			.filter(([, v]) => v !== undefined)
			.map(([k, v]) => [k, utf8.encode(k).length, v] as const)
			.sort(([a, al], [b, bl]) => al - bl || compareBytes(a, b));
		return `{${entries.map(([k, , v]) => `${JSON.stringify(k)}: ${pgText(v)}`).join(", ")}}`;
	}
	return JSON.stringify(value ?? null);
}

/** Merges `from` into `into` (changing it). Returns whether anything changed. */
export function mergeFields(into: Fields, from: Fields): boolean {
	let changed = false;
	for (const [name, field] of Object.entries(from)) {
		if (wins(field, into[name])) {
			into[name] = field;
			changed = true;
		}
	}
	return changed;
}

const keyOf = (kind: string, id: string) => `${kind}/${id}`;

export class Replica {
	#records = new Map<string, SyncRecord>();
	/** Records edited here and not yet confirmed by the server, with an edit count. */
	#pending = new Map<string, number>();
	#edits = 0;

	constructor(
		readonly clock: Clock,
		state?: ReplicaState,
	) {
		for (const record of state?.records ?? []) {
			this.#records.set(keyOf(record.kind, record.id), record);
			for (const field of Object.values(record.fields)) clock.observe(field.t);
		}
		for (const key of state?.pending ?? []) this.#pending.set(key, 0);
	}

	get(kind: string, id: string): SyncRecord | undefined {
		return this.#records.get(keyOf(kind, id));
	}

	value(kind: string, id: string, field: string): Value | undefined {
		return this.get(kind, id)?.fields[field]?.v;
	}

	all(kind: string): SyncRecord[] {
		return [...this.#records.values()].filter((r) => r.kind === kind);
	}

	/**
	 * An edit made here: stamps the fields whose value changes. Returns
	 * whether any did.
	 */
	set(kind: string, id: string, values: Record<string, Value>): boolean {
		const key = keyOf(kind, id);
		const record = this.#records.get(key) ?? { kind, id, fields: {} };
		const changes = Object.entries(values).filter(
			([name, v]) => !(name in record.fields) || stable(record.fields[name].v) !== stable(v),
		);
		if (changes.length === 0) return false;
		const t = this.clock.next();
		for (const [name, v] of changes) record.fields[name] = { v, t };
		this.#records.set(key, record);
		this.#pending.set(key, ++this.#edits);
		return true;
	}

	/**
	 * A record every device would make the same way (a calendar event's task),
	 * stamped older than any edit: any device's edit, or deletion, beats it.
	 * Does nothing if the record exists, even deleted. Returns whether it made it.
	 */
	seed(kind: string, id: string, values: Record<string, Value>): boolean {
		const key = keyOf(kind, id);
		if (this.#records.has(key)) return false;
		const fields = Object.fromEntries(Object.entries(values).map(([name, v]) => [name, { v, t: ZERO_STAMP }]));
		this.#records.set(key, { kind, id, fields });
		this.#pending.set(key, ++this.#edits);
		return true;
	}

	/**
	 * Merges records from elsewhere. Returns the kinds that changed. With
	 * `upload`, records that changed are also sent on (for records from
	 * another profile on this device, which the server hasn't seen).
	 */
	merge(records: SyncRecord[], { upload = false } = {}): Set<string> {
		const changed = new Set<string>();
		for (const incoming of records) {
			if (upload && this.#changes(incoming)) this.#pending.set(keyOf(incoming.kind, incoming.id), ++this.#edits);
			for (const field of Object.values(incoming.fields)) this.clock.observe(field.t);
			const key = keyOf(incoming.kind, incoming.id);
			const record = this.#records.get(key);
			if (!record) {
				this.#records.set(key, structuredClone(incoming));
				changed.add(incoming.kind);
			} else if (mergeFields(record.fields, structuredClone(incoming.fields))) {
				changed.add(incoming.kind);
			}
		}
		return changed;
	}

	/** Whether merging `incoming` would change anything. */
	#changes(incoming: SyncRecord): boolean {
		const record = this.#records.get(keyOf(incoming.kind, incoming.id));
		return !record || Object.entries(incoming.fields).some(([name, field]) => wins(field, record.fields[name]));
	}

	/** Records to send to the server, and a token to confirm them with once it has them. */
	outbox(): { records: SyncRecord[]; token: Map<string, number> } {
		const token = new Map(this.#pending);
		const records = [...token.keys()].map((key) => structuredClone(this.#records.get(key)!)).filter(Boolean);
		return { records, token };
	}

	/** The server has the records from outbox(): unless edited since, they're no longer pending. */
	confirm(token: Map<string, number>) {
		for (const [key, edit] of token) {
			if (this.#pending.get(key) === edit) this.#pending.delete(key);
		}
	}

	get pendingCount(): number {
		return this.#pending.size;
	}

	toJSON(): ReplicaState {
		return { records: [...this.#records.values()], pending: [...this.#pending.keys()] };
	}
}

// --- Tasks ---------------------------------------------------------------------

export const TASK = "task";

/** A task's synced fields, apart from its position and whether it's deleted. */
function taskValues(task: Task): Record<string, Value> {
	return {
		name: task.name,
		description: task.description ?? "",
		estimate: task.estimatedPomodoros ?? null,
		done: task.done,
		calendarEventId: task.calendarEventId ?? null,
		calendarEventName: task.calendarEventName ?? null,
		calendarEventUrl: task.calendarEventUrl ?? null,
	};
}

const position = (record: SyncRecord) => String(record.fields.position?.v ?? "");
const byPosition = (a: SyncRecord, b: SyncRecord) => {
	const pa = position(a);
	const pb = position(b);
	return pa < pb ? -1 : pa > pb ? 1 : Number(a.id) - Number(b.id);
};

/**
 * The task list the records describe, in order. A task's pomodoro count is
 * worked out: `pomodoroBase` (counts from before pomodoros named their task)
 * plus the pomodoros in history done on it, from `counts`.
 */
export function readTasks(replica: Replica, counts: ReadonlyMap<number, number>): Task[] {
	return replica
		.all(TASK)
		.filter((r) => r.fields.deleted?.v !== true && r.fields.name)
		.sort(byPosition)
		.map((r) => {
			const f = (name: string) => r.fields[name]?.v ?? null;
			const id = Number(r.id);
			const task: Task = {
				id,
				name: String(f("name")),
				description: String(f("description") ?? ""),
				estimatedPomodoros: f("estimate") as number | null,
				completedPomodoros: Number(f("pomodoroBase") ?? 0) + (counts.get(id) ?? 0),
				done: f("done") === true,
			};
			if (f("calendarEventId") !== null) task.calendarEventId = String(f("calendarEventId"));
			if (f("calendarEventName") !== null) task.calendarEventName = String(f("calendarEventName"));
			if (f("calendarEventUrl") !== null) task.calendarEventUrl = String(f("calendarEventUrl"));
			return task;
		});
}

/**
 * Records the task list as it is here: stamps whatever differs from the
 * records (an edit, a move, a new task), and deletes tasks no longer in it.
 * Returns whether anything changed.
 *
 * Only call it with a list read from these records (readTasks) and then
 * edited: a task missing from it counts as deleted.
 */
export function writeTasks(replica: Replica, tasks: Task[]): boolean {
	const records = tasks.map((t) => replica.get(TASK, String(t.id)));
	const positions = placeTasks(
		records.map((r) => (r && r.fields.deleted?.v !== true && position(r) ? position(r) : undefined)),
	);
	let changed = false;
	tasks.forEach((task, i) => {
		const values: Record<string, Value> = { ...taskValues(task), position: positions[i], deleted: false };
		if (!records[i]?.fields.pomodoroBase) values.pomodoroBase = 0;
		if (replica.set(TASK, String(task.id), values)) changed = true;
	});
	const listed = new Set(tasks.map((t) => String(t.id)));
	for (const record of replica.all(TASK)) {
		if (!listed.has(record.id) && record.fields.deleted?.v !== true) {
			if (replica.set(TASK, record.id, { deleted: true })) changed = true;
		}
	}
	return changed;
}

/**
 * Adds a calendar event's task at the end, unless it was added before (and
 * maybe deleted since: then it stays deleted). Every device importing the
 * event makes the same task, so they merge into one. Returns whether it added it.
 */
export function addCalendarTask(replica: Replica, task: Task): boolean {
	const live = replica.all(TASK).filter((r) => r.fields.deleted?.v !== true && position(r));
	const last = live.sort(byPosition).at(-1);
	return replica.seed(TASK, String(task.id), {
		...taskValues(task),
		position: generateKeyBetween(last ? position(last) : null, null),
		deleted: false,
		pomodoroBase: 0,
	});
}

/**
 * Tasks from the task file used before records, stamped as old as can be:
 * the account's copy of any of them wins. `counts` are pomodoros in history
 * per task; the rest of a task's count becomes its `pomodoroBase`.
 */
export function seedTasks(replica: Replica, tasks: Task[], counts: ReadonlyMap<number, number>) {
	const positions = placeTasks(tasks.map(() => undefined));
	tasks.forEach((task, i) =>
		replica.seed(TASK, String(task.id), {
			...taskValues(task),
			position: positions[i],
			deleted: false,
			pomodoroBase: Math.max(0, (task.completedPomodoros ?? 0) - (counts.get(task.id) ?? 0)),
		}),
	);
}

/**
 * Adds `source`'s tasks after `target`'s, as edits made now (signing in adds
 * the signed-out tasks to the account). Tasks `target` has already, even
 * deleted, are left as they are there.
 */
export function appendTasks(target: Replica, source: Replica) {
	const none = new Map<number, number>();
	const extra = readTasks(source, none).filter((t) => !target.get(TASK, String(t.id)));
	if (extra.length === 0) return;
	writeTasks(target, [...readTasks(target, none), ...extra]);
	for (const task of extra) {
		target.set(TASK, String(task.id), { pomodoroBase: source.value(TASK, String(task.id), "pomodoroBase") ?? 0 });
	}
}

/**
 * Positions for a list, given each task's current one (undefined: new here).
 * The longest run already in order keeps its positions; every other task
 * (moved or new) gets one between its neighbors. So a move changes one
 * task's position, and moves on two devices don't undo each other.
 */
export function placeTasks(current: (string | undefined)[]): string[] {
	const keep = longestIncreasing(current);
	const result: string[] = [];
	let i = 0;
	while (i < current.length) {
		if (keep.has(i)) {
			result.push(current[i]!);
			i++;
			continue;
		}
		let end = i;
		while (end < current.length && !keep.has(end)) end++;
		const lower = result.length ? result[result.length - 1] : null;
		const upper = end < current.length ? current[end]! : null;
		result.push(...generateNKeysBetween(lower, upper, end - i));
		i = end;
	}
	return result;
}

/** Indexes of a longest strictly increasing run of the defined values. */
function longestIncreasing(values: (string | undefined)[]): Set<number> {
	const tails: number[] = []; // index ending the best run of each length
	const previous: number[] = new Array(values.length).fill(-1);
	values.forEach((value, i) => {
		if (value === undefined) return;
		let lo = 0;
		let hi = tails.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (values[tails[mid]]! < value) lo = mid + 1;
			else hi = mid;
		}
		previous[i] = lo > 0 ? tails[lo - 1] : -1;
		tails[lo] = i;
	});
	const keep = new Set<number>();
	for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = previous[i]) keep.add(i);
	return keep;
}

/**
 * A calendar event's task id: the same on every device, so two devices
 * importing one event make one task. (FNV-1a, cut to 52 bits: a safe
 * integer, and below the ids of hand-made tasks' range only by chance.)
 */
export function calendarTaskId(eventId: string): number {
	let hash = 0xcbf29ce484222325n;
	for (const byte of new TextEncoder().encode(eventId)) {
		hash ^= BigInt(byte);
		hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
	}
	return Number(hash & 0xfffffffffffffn);
}
