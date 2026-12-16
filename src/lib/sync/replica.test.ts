import { describe, expect, test } from "vitest";
import type { Task } from "../tasks";
import { Clock, ZERO_STAMP } from "./hlc";
import {
	Replica,
	TASK,
	addCalendarTask,
	appendTasks,
	seedTasks,
	calendarTaskId,
	mergeFields,
	placeTasks,
	readTasks,
	pgText,
	stable,
	wins,
	writeTasks,
	type SyncRecord,
} from "./replica";

// --- A simulated world: devices, a server, unreliable delivery ------------------

/** Seeded random numbers, so a failing run can be replayed. */
function rng(seed: number) {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return {
		next,
		int: (n: number) => Math.floor(next() * n),
		chance: (p: number) => next() < p,
		pick: <T>(items: T[]) => items[Math.floor(next() * items.length)],
	};
}

interface Pomodoro {
	id: string;
	taskId: number | null;
}

/** The server: merges records with the same rule, numbers every write. */
class Server {
	records = new Map<string, SyncRecord & { seq: number }>();
	pomodoros = new Map<string, Pomodoro & { seq: number }>();
	seq = 0;

	push(records: SyncRecord[], pomodoros: Pomodoro[]) {
		for (const incoming of records) {
			const key = `${incoming.kind}/${incoming.id}`;
			const current = this.records.get(key);
			if (!current) this.records.set(key, { ...structuredClone(incoming), seq: ++this.seq });
			else if (mergeFields(current.fields, structuredClone(incoming.fields))) current.seq = ++this.seq;
		}
		for (const p of pomodoros) {
			if (!this.pomodoros.has(p.id)) this.pomodoros.set(p.id, { ...p, seq: ++this.seq });
		}
	}

	pull(after: number) {
		return {
			records: [...this.records.values()].filter((r) => r.seq > after).map(({ seq: _, ...r }) => structuredClone(r)),
			pomodoros: [...this.pomodoros.values()].filter((p) => p.seq > after).map(({ seq: _, ...p }) => p),
			cursor: this.seq,
		};
	}
}

class Device {
	replica: Replica;
	/** The list as the UI holds it: read from the records, then edited. */
	tasks: Task[] = [];
	history = new Map<string, Pomodoro>();
	/** Pomodoros the server is known to have. */
	uploaded = new Set<string>();
	cursor = 0;
	lastDeleted: { task: Task; index: number } | null = null;

	constructor(
		readonly name: string,
		now: () => number,
	) {
		this.replica = new Replica(new Clock(name, now));
	}

	counts() {
		const counts = new Map<number, number>();
		for (const p of this.history.values()) {
			if (p.taskId !== null) counts.set(p.taskId, (counts.get(p.taskId) ?? 0) + 1);
		}
		return counts;
	}

	refresh() {
		this.tasks = readTasks(this.replica, this.counts());
	}

	/** What the app's save() does: record the list's edits. */
	save() {
		writeTasks(this.replica, this.tasks);
		this.refresh();
	}

	/** One sync, where the push reply and the pull reply can each get lost. */
	sync(server: Server, r: ReturnType<typeof rng>) {
		this.save(); // anything edited and not saved yet counts first
		const { records, token } = this.replica.outbox();
		const pomodoros = [...this.history.values()].filter((p) => !this.uploaded.has(p.id));
		server.push(records, pomodoros);
		if (!r.chance(0.15)) {
			this.replica.confirm(token);
			for (const p of pomodoros) this.uploaded.add(p.id);
		}
		const pulled = server.pull(this.cursor);
		if (r.chance(0.15)) return; // reply lost: the next sync pulls it again
		this.replica.merge(pulled.records);
		for (const p of pulled.pomodoros) {
			this.history.set(p.id, p);
			this.uploaded.add(p.id);
		}
		this.cursor = pulled.cursor;
		this.refresh();
	}
}

interface Log {
	created: Set<number>;
	deleted: Set<number>;
	undone: Set<number>;
	ops: string[];
}

function act(d: Device, devices: Device[], r: ReturnType<typeof rng>, log: Log, sharedPomodoro: { id: string; task: number | null }) {
	const tasks = d.tasks;
	const any = () => (tasks.length ? r.int(tasks.length) : -1);
	const op = r.int(10);
	switch (op) {
		case 0:
		case 1: {
			const id = Date.now() * 1000 + r.int(1_000_000) + log.created.size;
			tasks.splice(r.int(tasks.length + 1), 0, { id, name: `t${id % 1000}`, description: "", completedPomodoros: 0, done: false });
			log.created.add(id);
			log.ops.push(`${d.name} add ${id}`);
			break;
		}
		case 2: {
			const i = any();
			if (i < 0) return;
			tasks[i] = { ...tasks[i], name: `${tasks[i].name}'`, done: r.chance(0.3) };
			log.ops.push(`${d.name} edit ${tasks[i].id}`);
			break;
		}
		case 3: {
			const i = any();
			if (i < 0) return;
			const [task] = tasks.splice(i, 1);
			tasks.splice(r.int(tasks.length + 1), 0, task);
			log.ops.push(`${d.name} move ${task.id}`);
			break;
		}
		case 4: {
			const i = any();
			if (i < 0) return;
			const [task] = tasks.splice(i, 1);
			d.lastDeleted = { task, index: i };
			log.deleted.add(task.id);
			log.ops.push(`${d.name} delete ${task.id}`);
			break;
		}
		case 5: {
			if (!d.lastDeleted) return;
			const { task, index } = d.lastDeleted;
			d.lastDeleted = null;
			if (tasks.some((t) => t.id === task.id)) return;
			tasks.splice(Math.min(index, tasks.length), 0, task);
			log.undone.add(task.id);
			log.ops.push(`${d.name} undo ${task.id}`);
			break;
		}
		case 6: {
			// A pomodoro this device alone finished.
			const i = any();
			const id = `p${r.int(1e9)}`;
			d.history.set(id, { id, taskId: i < 0 ? null : tasks[i].id });
			log.ops.push(`${d.name} pomodoro ${id}`);
			break;
		}
		case 7: {
			// The synced timer's pomodoro: every device that's running it may finish it.
			// Each device credits its own current task, which can differ for a moment.
			sharedPomodoro.task = tasks.length && r.chance(0.5) ? tasks[0].id : sharedPomodoro.task;
			// Recorded once per device (the app's history skips ids it has); the
			// server keeps the first copy, which every device then takes.
			if (!d.history.has(sharedPomodoro.id)) d.history.set(sharedPomodoro.id, { id: sharedPomodoro.id, taskId: sharedPomodoro.task });
			log.ops.push(`${d.name} shared pomodoro ${sharedPomodoro.id}`);
			if (r.chance(0.3)) {
				sharedPomodoro.id = `s${r.int(1e9)}`;
				sharedPomodoro.task = null;
			}
			break;
		}
		case 8: {
			// Importing a calendar event (two devices can import the same one).
			const event = `event${r.int(4)}`;
			const id = calendarTaskId(event);
			d.save(); // the app saves the list before importing
			if (!addCalendarTask(d.replica, { id, name: event, description: "", estimatedPomodoros: r.int(4), completedPomodoros: 0, done: false, calendarEventId: event, calendarEventName: event })) return;
			d.refresh();
			log.created.add(id);
			log.ops.push(`${d.name} import ${event}`);
			break;
		}
		default:
			return;
	}
	if (r.chance(0.8)) d.save();
	void devices;
}

function simulate(seed: number) {
	const r = rng(seed);
	let time = 1_800_000_000_000;
	const skew = [0, -90_000, 120_000]; // clocks that disagree by minutes
	const server = new Server();
	const devices = ["a", "b", "c"].map((name, i) => new Device(name, () => time + skew[i]));
	const log: Log = { created: new Set(), deleted: new Set(), undone: new Set(), ops: [] };
	const shared = { id: "s0", task: null as number | null };
	const offline = new Set<Device>();

	for (let step = 0; step < 120; step++) {
		time += r.int(5_000);
		const d = r.pick(devices);
		if (r.chance(0.05)) offline.has(d) ? offline.delete(d) : offline.add(d);
		if (r.chance(0.35) && !offline.has(d)) d.sync(server, r);
		else act(d, devices, r, log, shared);
	}
	// Everyone back online and quiet: sync until nothing moves.
	for (let round = 0; round < 6; round++) {
		for (const d of devices) d.sync(server, { ...r, chance: () => false });
	}
	return { server, devices, log };
}

describe("simulated devices", () => {
	// More with SYNC_RUNS=20000 yarn test.
	const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env;
	const runs = Number(env?.SYNC_RUNS ?? 2000);
	test(`${runs} random histories all converge`, () => {
		for (let seed = 1; seed <= runs; seed++) {
			const { devices, log } = simulate(seed);
			const where = `seed ${seed}:\n${log.ops.join("\n")}`;
			const [a, ...others] = devices;
			for (const d of others) {
				expect(stable(d.replica.toJSON().records.sort(byKey)), where).toBe(stable(a.replica.toJSON().records.sort(byKey)));
				expect(d.tasks, where).toEqual(a.tasks);
			}
			for (const d of devices) expect(d.replica.pendingCount, where).toBe(0);

			const live = new Set(a.tasks.map((t) => t.id));
			// Nothing disappears unless it was deleted somewhere.
			for (const id of log.created) {
				if (!live.has(id)) expect(log.deleted.has(id), `${where}\nlost ${id}`).toBe(true);
			}
			// A deleted task stays deleted unless someone undid it.
			for (const id of log.deleted) {
				if (live.has(id)) expect(log.undone.has(id), `${where}\nback ${id}`).toBe(true);
			}
			// Each pomodoro counts once, toward its task.
			const counts = new Map<number, number>();
			for (const p of a.history.values()) if (p.taskId !== null) counts.set(p.taskId, (counts.get(p.taskId) ?? 0) + 1);
			for (const t of a.tasks) expect(t.completedPomodoros, where).toBe(counts.get(t.id) ?? 0);
			// One task per calendar event.
			const events = a.tasks.map((t) => t.calendarEventId).filter(Boolean);
			expect(new Set(events).size, where).toBe(events.length);
		}
	}, 600_000);
});

const byKey = (x: SyncRecord, y: SyncRecord) => (`${x.kind}/${x.id}` < `${y.kind}/${y.id}` ? -1 : 1);

// --- Small cases -------------------------------------------------------------------

describe("merging", () => {
	const at = (ms: number, device = "x") => new Clock(device, () => ms);

	test("an edit there and a move here both survive", () => {
		const a = new Replica(at(1, "a"));
		writeTasks(a, [
			{ id: 1, name: "one", description: "", completedPomodoros: 0, done: false },
			{ id: 2, name: "two", description: "", completedPomodoros: 0, done: false },
		]);
		const b = new Replica(at(2, "b"));
		b.merge(a.outbox().records);
		const listA = readTasks(a, new Map());
		writeTasks(a, [listA[1], listA[0]]); // a moves two up
		const listB = readTasks(b, new Map());
		writeTasks(b, [{ ...listB[0], name: "ONE" }, listB[1]]); // b renames one
		a.merge(b.outbox().records);
		b.merge(a.outbox().records);
		for (const r of [a, b]) expect(readTasks(r, new Map()).map((t) => t.name)).toEqual(["two", "ONE"]);
	});

	test("a slow clock's later edit still wins once it has seen the other", () => {
		const fast = new Replica(at(10_000, "fast"));
		fast.set("settings", "s", { volume: 1 });
		const slow = new Replica(at(5, "slow"));
		slow.merge(fast.outbox().records);
		slow.set("settings", "s", { volume: 2 });
		fast.merge(slow.outbox().records);
		expect(fast.value("settings", "s", "volume")).toBe(2);
	});

	test("data from before stamps loses to any edit", () => {
		const r = new Replica(at(1));
		r.merge([{ kind: "x", id: "1", fields: { v: { v: "old", t: ZERO_STAMP } } }]);
		r.set("x", "1", { v: "new" });
		r.merge([{ kind: "x", id: "1", fields: { v: { v: "old", t: ZERO_STAMP } } }]);
		expect(r.value("x", "1", "v")).toBe("new");
	});

	test("saving an unchanged list changes nothing", () => {
		const r = new Replica(at(1));
		writeTasks(r, [{ id: 1, name: "one", description: "", completedPomodoros: 0, done: false }]);
		const { token } = r.outbox();
		r.confirm(token);
		expect(writeTasks(r, readTasks(r, new Map()))).toBe(false);
		expect(r.pendingCount).toBe(0);
	});

	test("placing: only moved and new tasks get positions", () => {
		const current = ["a1", undefined, "a0", "a3"];
		const placed = placeTasks(current);
		expect(placed.filter((p, i) => p === current[i])).toHaveLength(2); // a longest run kept
		expect(placed[3]).toBe("a3");
		expect([...placed].sort()).toEqual(placed);
	});

	test("signing in puts the signed-out tasks after the account's, keeping their pomodoros", () => {
		const t = (id: number, name: string, extra = {}): Task => ({ id, name, description: "", completedPomodoros: 0, done: false, ...extra });
		const account = new Replica(at(5, "acct"));
		writeTasks(account, [t(1, "mine"), t(2, "both")]);
		const local = new Replica(at(9, "here"));
		seedTasks(local, [t(3, "old", { completedPomodoros: 4 }), t(2, "both, edited signed out")], new Map([[3, 1]]));
		writeTasks(local, [...readTasks(local, new Map()), t(4, "new")]);
		appendTasks(account, local);
		const list = readTasks(account, new Map());
		expect(list.map((x) => x.name)).toEqual(["mine", "both", "old", "new"]);
		expect(list.find((x) => x.id === 3)?.completedPomodoros).toBe(3); // 4 counted, 1 of them in history
		// The appended ones go to the server.
		expect(account.outbox().records.map((r) => r.id).sort()).toEqual(["1", "2", "3", "4"]);
	});

	test("records from another profile are sent on only if they change something", () => {
		const r = new Replica(at(5));
		r.set("settings", "settings", { theme: "rose" });
		r.confirm(r.outbox().token);
		r.merge([{ kind: "settings", id: "settings", fields: { theme: { v: "teal", t: ZERO_STAMP } } }], { upload: true });
		expect(r.pendingCount).toBe(0);
		r.merge([{ kind: "settings", id: "settings", fields: { theme: { v: "teal", t: "999999999999999:000000:x" } } }], { upload: true });
		expect(r.pendingCount).toBe(1);
		expect(r.value("settings", "settings", "theme")).toBe("teal");
	});

	test("calendar task ids are stable safe integers", () => {
		expect(calendarTaskId("abc")).toBe(calendarTaskId("abc"));
		expect(calendarTaskId("abc")).not.toBe(calendarTaskId("abd"));
		expect(Number.isSafeInteger(calendarTaskId("x".repeat(200)))).toBe(true);
	});
});

describe("ties between equal stamps", () => {
	test("are broken on the text Postgres gives jsonb, so the server agrees", () => {
		// Each written by Postgres from the same value: select v::text.
		expect(
			pgText({ phase: "pomodoro", breakFrom: null, endsAt: "2026-12-16T02:27:08Z", remainingMs: 60000, a: [1, 2.5, { zz: true, b: "x" }] }),
		).toBe('{"a": [1, 2.5, {"b": "x", "zz": true}], "phase": "pomodoro", "endsAt": "2026-12-16T02:27:08Z", "breakFrom": null, "remainingMs": 60000}');
		expect(pgText('café "quoted"\n\t')).toBe('"café \\"quoted\\"\\n\\t"');
		expect(pgText([])).toBe("[]");
		expect(pgText({})).toBe("{}");
		expect(pgText(6.5)).toBe("6.5");
		expect(pgText(-0.25)).toBe("-0.25");
		expect(pgText({ "émoji 😀": 1, é: 2, z: 3 })).toBe('{"z": 3, "é": 2, "émoji 😀": 1}');
	});

	test("pick the winner the server picks", () => {
		const t = ZERO_STAMP;
		// By JSON.stringify with sorted keys, {"breakFrom":...} would decide; Postgres starts at "phase".
		const a = { phase: "pomodoro", breakFrom: { id: 1 } };
		const b = { phase: "shortBreak", breakFrom: null };
		expect(wins({ v: b, t }, { v: a, t })).toBe(true);
		expect(wins({ v: a, t }, { v: b, t })).toBe(false);
	});
});

describe("the clock", () => {
	test("doesn't follow a stamp from a clock set years ahead", () => {
		const clock = new Clock("a", () => 1_000);
		clock.observe(`${"4".padStart(15, "0")}000000000:000000:wrong`);
		expect(clock.next()).toBe(`${"1000".padStart(15, "0")}:000000:a`);
	});

	test("moves to the next millisecond when the counter is full", () => {
		const clock = new Clock("a", () => 1_000);
		clock.observe(`${"1000".padStart(15, "0")}:999998:b`);
		const stamps = [clock.next(), clock.next()];
		expect(stamps).toEqual([`${"1000".padStart(15, "0")}:999999:a`, `${"1001".padStart(15, "0")}:000000:a`]);
		expect(stamps[1] > stamps[0]).toBe(true);
	});
});
