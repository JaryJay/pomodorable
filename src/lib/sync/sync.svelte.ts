import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { RealtimeChannel } from "@supabase/supabase-js";
import type { Task } from "../tasks";
import { settings, type Settings } from "../appSettings.svelte";
import { account } from "./account.svelte";
import { supabase } from "./supabase";
import { afterUpload, localChanges, mergeRemote, type Snapshot, type TaskRow } from "./taskMerge";

/**
 * Keeps a signed-in user's devices in step. Everything still lives on the
 * device first (the app works the same offline or signed out); this uploads
 * local changes and applies changes from other devices, both on sign-in and
 * live while the app runs. What syncs:
 *
 * - Pomodoro history: added on any device, merged by id everywhere. XP comes
 *   from it, so XP follows the account.
 * - Purchases: the account's are what's owned (bought on the server).
 * - Tasks: see taskMerge.ts.
 * - Settings: all but the per-device ones (see DEVICE_SETTINGS).
 * - The timer: start/pause/skip on one device shows on all.
 */

export const syncStatus: {
	state: "off" | "syncing" | "synced" | "retrying" | "offline";
	lastSyncedAt: number | null;
} = $state({ state: "off", lastSyncedAt: null });

/** This device, to ignore our own timer changes when they come back. */
const DEVICE_ID = (() => {
	const key = "pomodorable.deviceId";
	let id = localStorage.getItem(key);
	if (!id) {
		id = crypto.randomUUID();
		localStorage.setItem(key, id);
	}
	return id;
})();

/** Settings that stay on each device instead of syncing. */
const DEVICE_SETTINGS: (keyof Settings)[] = ["startOnLaunch", "showInMenuBar", "soundVolume", "discordPresence"];

const storageKey = (what: string) => `pomodorable.sync.${account.user?.id}.${what}`;
const loadJson = <T>(what: string, fallback: T): T => {
	try {
		return JSON.parse(localStorage.getItem(storageKey(what)) ?? "null") ?? fallback;
	} catch {
		return fallback;
	}
};
const saveJson = (what: string, value: unknown) => localStorage.setItem(storageKey(what), JSON.stringify(value));

/** JSON with keys sorted, so the same data always makes the same string. */
function stable(value: unknown): string {
	return JSON.stringify(value, (_key, v) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
			: v,
	);
}

/** Runs one at a time, in order (each part's uploads and downloads mustn't overlap). */
function serial() {
	let chain = Promise.resolve();
	return (job: () => Promise<void>) => {
		const run = chain.then(job);
		chain = run.catch(() => {});
		return run;
	};
}

const failed = (e: unknown) => {
	console.error("Sync:", e);
	syncStatus.state = navigator.onLine ? "retrying" : "offline";
	scheduleRetry();
};
const succeeded = () => {
	syncStatus.state = "synced";
	syncStatus.lastSyncedAt = Date.now();
};

// --- Pomodoro history ---------------------------------------------------------

interface HistoryEntry {
	id: string;
	startedAt: string | null;
	completedAt: string;
	durationMs: number;
	overtimeMs: number;
	taskId: number | null;
	taskName: string | null;
}

const historyQueue = serial();

/** Uploads pomodoros the server doesn't have and adds the ones this device doesn't. */
function syncHistory() {
	return historyQueue(async () => {
		const remote: Record<string, unknown>[] = [];
		for (let from = 0; ; from += 1000) {
			const { data, error } = await supabase.from("pomodoros").select("*").range(from, from + 999);
			if (error) throw error;
			remote.push(...data);
			if (data.length < 1000) break;
		}
		const local = await invoke<HistoryEntry[]>("get_history");

		const remoteIds = new Set(remote.map((r) => r.id as string));
		const toUpload = local
			.filter((e) => !remoteIds.has(e.id) && e.durationMs > 0 && e.durationMs <= 24 * 3600_000)
			.map((e) => ({
				id: e.id,
				started_at: e.startedAt,
				completed_at: e.completedAt,
				duration_ms: e.durationMs,
				overtime_ms: Math.min(Math.max(e.overtimeMs ?? 0, 0), e.durationMs),
				task_id: e.taskId,
				task_name: e.taskName,
			}));
		for (let i = 0; i < toUpload.length; i += 500) {
			const { error } = await supabase
				.from("pomodoros")
				.upsert(toUpload.slice(i, i + 500), { onConflict: "user_id,id", ignoreDuplicates: true });
			if (error) throw error;
		}

		await mergeRemotePomodoros(remote);
	});
}

function mergeRemotePomodoros(rows: Record<string, unknown>[]) {
	const entries = rows.map((r) => ({
		id: r.id,
		startedAt: r.started_at,
		completedAt: r.completed_at,
		durationMs: Number(r.duration_ms),
		overtimeMs: Number(r.overtime_ms),
		taskId: r.task_id === null ? null : Number(r.task_id),
		taskName: r.task_name,
	}));
	return entries.length ? invoke("history_merge", { entries }) : Promise.resolve();
}

// --- Purchases ----------------------------------------------------------------

interface Purchase {
	itemId: string;
	price: number;
	purchasedAt: string;
}

const purchaseQueue = serial();

/**
 * Makes this device own what the account owns. Things bought on this device
 * before signing in are bought for the account first (if the coins allow).
 */
function syncPurchases(carryOverLocal = false) {
	return purchaseQueue(async () => {
		if (carryOverLocal) {
			const { data } = await supabase.from("purchases").select("item_id");
			const owned = new Set((data ?? []).map((r) => r.item_id as string));
			for (const p of await invoke<Purchase[]>("get_purchases")) {
				if (owned.has(p.itemId)) continue;
				const { error } = await supabase.rpc("buy_item", { item: p.itemId });
				if (error) console.warn(`Couldn't carry over ${p.itemId}:`, error.message);
			}
		}
		const { data, error } = await supabase.from("purchases").select("item_id, price, purchased_at");
		if (error) throw error;
		const purchases: Purchase[] = data.map((r) => ({
			itemId: r.item_id,
			price: r.price,
			purchasedAt: r.purchased_at,
		}));
		await invoke("set_purchases", { purchases });
		onWalletChanged?.();
	});
}

let onWalletChanged: (() => void) | undefined;
/** Lets rewards refresh its wallet after purchases sync (it imports this module). */
export const setWalletListener = (fn: () => void) => (onWalletChanged = fn);

/** Buys an item for the account. Throws a readable message if it can't. */
export async function buyForAccount(itemId: string) {
	const { error } = await supabase.rpc("buy_item", { item: itemId });
	if (error) throw new Error(error.message);
	await syncPurchases();
}

// --- Tasks ----------------------------------------------------------------------

/** How the task list lets sync read and replace it (TaskList.svelte registers). */
export interface TaskListHandle {
	get(): Task[];
	/** Replaces the list with changes from other devices; resolves once it's saved to disk. */
	set(tasks: Task[]): Promise<void>;
}

let taskList: TaskListHandle | null = null;
const taskQueue = serial();
let taskUploadTimer: ReturnType<typeof setTimeout> | undefined;

export function attachTaskList(handle: TaskListHandle) {
	taskList = handle;
	// It was just loaded from disk, so as it stands it's saved, and it's what
	// later saves are compared with to see what was deleted.
	const loaded = $state.snapshot(handle.get());
	savedTasks ??= Promise.resolve(loaded);
	savedIds = new Set(loaded.map((t) => t.id));
	if (account.user) downloadTasks().catch(failed);
}

/**
 * The list as last written to disk. Uploads use this, never the list in memory:
 * recording "the server has this task" for a task that isn't saved here yet
 * would, after a reload or crash, leave the two out of step.
 */
let savedTasks: Promise<Task[]> | null = null;
/** Ids in the list as last saved, to see which tasks each save removes. */
let savedIds: Set<number> | null = null;
/** Each save's removals are worked out in order. */
let saveChain: Promise<unknown> = Promise.resolve();
/** Set while applying other devices' changes, whose removals aren't ours to upload. */
let applyingRemote = false;

/**
 * Tasks deleted on this device whose deletion hasn't reached the server yet.
 * Kept for the device (not per account), so deleting while signed out counts.
 */
const PENDING_DELETES_KEY = "pomodorable.sync.pendingDeletes";
const pendingDeletes = (): Set<number> => {
	try {
		return new Set(JSON.parse(localStorage.getItem(PENDING_DELETES_KEY) ?? "[]"));
	} catch {
		return new Set();
	}
};
const setPendingDeletes = (ids: Set<number>) => localStorage.setItem(PENDING_DELETES_KEY, JSON.stringify([...ids]));

/** Called with every local save: records deletions, and uploads shortly after it's written (coalesced). */
export function tasksChanged(saved: Promise<Task[]>) {
	savedTasks = saved;
	const fromRemote = applyingRemote;
	saveChain = saveChain
		.then(() => saved)
		.then((tasks) => {
			const ids = new Set(tasks.map((t) => t.id));
			if (savedIds && !fromRemote) {
				const removed = [...savedIds].filter((id) => !ids.has(id));
				if (removed.length) setPendingDeletes(new Set([...pendingDeletes(), ...removed]));
			}
			savedIds = ids;
		})
		.catch(() => {});
	if (!account.user) return;
	clearTimeout(taskUploadTimer);
	taskUploadTimer = setTimeout(() => uploadTasks().catch(failed), 400);
}

function uploadTasks() {
	return taskQueue(async () => {
		if (!taskList || !account.user || !savedTasks) return;
		const tasks = await savedTasks.catch(() => null);
		if (!tasks) return; // not saved: don't claim anything about it
		await saveChain; // deletions recorded
		const snapshot = loadJson<Snapshot>("tasks", {});
		const { upserts, deletes } = localChanges(tasks, snapshot, pendingDeletes());
		if (!upserts.length && !deletes.length) return;
		if (upserts.length) {
			const { error } = await supabase.from("tasks").upsert(
				upserts.map((r) => ({ ...r, deleted_at: null })),
				{ onConflict: "user_id,id" },
			);
			if (error) throw error;
		}
		if (deletes.length) {
			const { error } = await supabase
				.from("tasks")
				.update({ deleted_at: new Date().toISOString() })
				.in("id", deletes);
			if (error) throw error;
		}
		saveJson("tasks", afterUpload(snapshot, upserts, deletes));
		const pending = pendingDeletes();
		deletes.forEach((id) => pending.delete(id));
		setPendingDeletes(pending);
		succeeded();
	});
}

async function applyTaskRows(rows: TaskRow[]) {
	if (!taskList) return;
	const pending = pendingDeletes();
	const merged = mergeRemote($state.snapshot(taskList.get()), loadJson<Snapshot>("tasks", {}), rows, pending);
	// Save the list before recording what the server has, so the two never
	// disagree about a task this device doesn't have yet.
	if (merged.changed) {
		applyingRemote = true;
		const saved = taskList.set(merged.tasks);
		applyingRemote = false;
		await saved;
	}
	saveJson("tasks", merged.snapshot);
	// Deleted on the server already: nothing left to upload for those.
	const gone = rows.filter((r) => r.deleted_at && pending.has(Number(r.id)));
	if (gone.length) {
		const now = pendingDeletes();
		gone.forEach((r) => now.delete(Number(r.id)));
		setPendingDeletes(now);
	}
}

function downloadTasks() {
	return taskQueue(async () => {
		if (!taskList) return;
		const { data, error } = await supabase.from("tasks").select("*");
		if (error) throw error;
		await applyTaskRows(data as TaskRow[]);
	}).then(() => uploadTasks());
}

// --- Settings -------------------------------------------------------------------

const settingsQueue = serial();
/** The synced settings as last uploaded or applied, to spot local changes. */
let lastSettings: string | null = null;

function sharedSettings(): Partial<Settings> {
	const shared: Record<string, unknown> = { ...$state.snapshot(settings) };
	for (const key of DEVICE_SETTINGS) delete shared[key];
	return shared as Partial<Settings>;
}

function applySettings(data: Partial<Settings>) {
	const incoming = { ...data };
	for (const key of DEVICE_SETTINGS) delete incoming[key];
	lastSettings = stable({ ...sharedSettings(), ...incoming });
	Object.assign(settings, incoming);
}

function uploadSettings() {
	return settingsQueue(async () => {
		if (!account.user) return;
		const data = sharedSettings();
		const key = stable(data);
		if (key === lastSettings) return;
		const { error } = await supabase.from("settings").upsert({ data }, { onConflict: "user_id" });
		if (error) throw error;
		lastSettings = key;
		saveJson("settingsPending", false);
		succeeded();
	});
}

/** On sign-in: the account's settings win, unless this device has changes it couldn't upload. */
function downloadSettings() {
	return settingsQueue(async () => {
		const { data, error } = await supabase.from("settings").select("data").maybeSingle();
		if (error) throw error;
		if (data && !loadJson("settingsPending", false)) applySettings(data.data);
	}).then(() => uploadSettings());
}

// Upload settings shortly after they change.
let settingsTimer: ReturnType<typeof setTimeout> | undefined;
const stopSettingsEffect = $effect.root(() => {
	$effect(() => {
		const key = stable(sharedSettings());
		if (!account.user || lastSettings === null || key === lastSettings) return;
		saveJson("settingsPending", true);
		clearTimeout(settingsTimer);
		settingsTimer = setTimeout(() => uploadSettings().catch(failed), 800);
	});
});

// --- Timer ----------------------------------------------------------------------

const timerQueue = serial();
/** The synced timer as last uploaded or applied, to spot local changes. */
let lastTimer: string | null = null;

async function uploadTimerIfChanged() {
	return timerQueue(async () => {
		if (!account.user || lastTimer === null) return;
		const data = await invoke<unknown>("timer_get_synced");
		const key = stable(data);
		if (key === lastTimer) return;
		lastTimer = key;
		saveJson("timerChangedAt", Date.now());
		const { error } = await supabase
			.from("timer_state")
			.upsert({ data, device_id: DEVICE_ID }, { onConflict: "user_id" });
		if (error) {
			lastTimer = null; // try again on the next sync
			throw error;
		}
		succeeded();
	});
}

async function applyTimer(data: unknown) {
	lastTimer = stable(data);
	await invoke("timer_apply_synced", { synced: data });
	lastTimer = stable(await invoke("timer_get_synced"));
}

/** On sign-in: whichever timer changed last wins. */
function downloadTimer() {
	return timerQueue(async () => {
		const { data, error } = await supabase.from("timer_state").select("data, updated_at").maybeSingle();
		if (error) throw error;
		const localChangedAt = loadJson<number>("timerChangedAt", 0);
		if (data && Date.parse(data.updated_at) > localChangedAt) {
			await applyTimer(data.data);
		} else {
			lastTimer = ""; // differs from anything: uploads ours next
		}
	}).then(() => uploadTimerIfChanged());
}

const stopTimerListener = listen("timer-state", () => {
	uploadTimerIfChanged().catch(failed);
});
stopTimerListener.catch(console.error);

// --- Starting and stopping ------------------------------------------------------

let channel: RealtimeChannel | null = null;
let syncedUserId: string | null = null;

// --- Retrying ------------------------------------------------------------------
// Anything that fails is retried by syncing everything again, waiting twice as
// long after each failure in a row (from about 2 s up to 5 minutes, with some
// jitter so devices don't retry in lockstep). A full sync that works resets it.

const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 5 * 60_000;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
/** Whether the sync being retried is the first since signing in (see syncAll). */
let retryFirstTime = false;

/** The wait before the next retry: doubles each time, up to the maximum, ±20%. */
export function nextRetryDelay(failuresInARow: number, random = Math.random()): number {
	const base = Math.min(RETRY_FIRST_MS * 2 ** failuresInARow, RETRY_MAX_MS);
	return Math.round(base * (0.8 + 0.4 * random));
}
let failuresInARow = 0;

function scheduleRetry() {
	if (retryTimer !== undefined || !account.user) return; // one retry pending at a time
	const delay = nextRetryDelay(failuresInARow++);
	retryTimer = setTimeout(() => {
		retryTimer = undefined;
		if (account.user) syncAll(retryFirstTime);
	}, delay);
}

function stopRetrying() {
	clearTimeout(retryTimer);
	retryTimer = undefined;
	failuresInARow = 0;
	retryFirstTime = false;
}

/** Everything, both ways. `firstTime` is the first sync after signing in here. */
async function syncAll(firstTime = false) {
	syncStatus.state = "syncing";
	try {
		await syncHistory();
		await Promise.all([syncPurchases(firstTime), downloadSettings(), downloadTimer(), downloadTasks()]);
		stopRetrying();
		succeeded();
	} catch (e) {
		retryFirstTime ||= firstTime;
		failed(e);
	}
}

function subscribe(userId: string) {
	const filter = `user_id=eq.${userId}`;
	channel = supabase
		.channel(`user:${userId}`)
		.on("postgres_changes", { event: "*", schema: "public", table: "tasks", filter }, (payload) => {
			if (payload.new && "id" in payload.new) taskQueue(() => applyTaskRows([payload.new as TaskRow])).catch(failed);
		})
		.on("postgres_changes", { event: "INSERT", schema: "public", table: "pomodoros", filter }, (payload) => {
			mergeRemotePomodoros([payload.new]).catch(failed);
		})
		.on("postgres_changes", { event: "*", schema: "public", table: "purchases", filter }, () => {
			syncPurchases().catch(failed);
		})
		.on("postgres_changes", { event: "*", schema: "public", table: "settings", filter }, (payload) => {
			const data = (payload.new as { data?: Partial<Settings> }).data;
			if (data) settingsQueue(async () => applySettings(data)).catch(failed);
		})
		.on("postgres_changes", { event: "*", schema: "public", table: "timer_state", filter }, (payload) => {
			const row = payload.new as { data?: unknown; device_id?: string };
			if (row.data && row.device_id !== DEVICE_ID) timerQueue(() => applyTimer(row.data)).catch(failed);
		})
		.subscribe((status) => {
			// After a dropped connection, catch up on anything missed.
			if (status === "SUBSCRIBED" && syncStatus.state === "offline") syncAll().catch(failed);
			if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") syncStatus.state = "offline";
		});
}

const stopAccountEffect = $effect.root(() => {
	$effect(() => {
		const userId = account.user?.id ?? null;
		if (userId === syncedUserId) return;
		syncedUserId = userId;
		lastSettings = null;
		lastTimer = null;
		stopRetrying();
		if (channel) {
			supabase.removeChannel(channel);
			channel = null;
		}
		if (!userId) {
			syncStatus.state = "off";
			return;
		}
		const firstTime = !localStorage.getItem(storageKey("signedInBefore"));
		localStorage.setItem(storageKey("signedInBefore"), "1");
		subscribe(userId);
		syncAll(firstTime);
	});
});

// Pomodoros finished here go up right away. Back online, retry now rather
// than waiting out the backoff.
const stopPomodoroListener = listen("pomodoro-completed", () => {
	if (account.user) syncHistory().catch(failed);
});
stopPomodoroListener.catch(console.error);
window.addEventListener("online", onOnline);
function onOnline() {
	if (!account.user) return;
	const firstTime = retryFirstTime;
	stopRetrying();
	syncAll(firstTime);
}

// In development, Vite can swap this module for a new copy without reloading
// the page. Shut this copy down so two of them don't sync side by side.
import.meta.hot?.dispose(() => {
	stopRetrying();
	clearTimeout(taskUploadTimer);
	clearTimeout(settingsTimer);
	if (channel) supabase.removeChannel(channel);
	channel = null;
	taskList = null;
	stopTimerListener.then((stop) => stop());
	stopPomodoroListener.then((stop) => stop());
	window.removeEventListener("online", onOnline);
	stopSettingsEffect();
	stopAccountEffect();
});
