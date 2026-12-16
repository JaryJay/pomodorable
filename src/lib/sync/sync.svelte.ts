import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { settings, type Settings } from "../appSettings.svelte";
import { taskStore } from "../taskStore.svelte";
import { account, endSession, watchAccount } from "./account.svelte";
import type { Json, Tables, TablesInsert } from "./database.types";
import { supabase } from "./supabase";
import { afterUpload, appendToAccount, localChanges, mergeRemote, type TaskRow } from "./taskMerge";

/**
 * Keeps a signed-in user's devices in step. Everything still lives on the
 * device first (the app works the same offline or signed out); this uploads
 * local changes and applies changes from other devices, both on sign-in and
 * live while the app runs. What syncs:
 *
 * - Pomodoro history: added on any device, merged by id everywhere. XP comes
 *   from it, so XP follows the account.
 * - Purchases: the account's are what's owned (bought on the server).
 *
 * Signing in adds what's on this device (made while signed out) to the
 * account. Signing out takes the account's tasks, history and purchases off the
 * device, so another account can sign in with nothing carried across.
 * - Tasks: see taskMerge.ts.
 * - Settings: all but the per-device ones (see DEVICE_SETTINGS).
 * - The timer: start/pause/skip on one device shows on all.
 *
 * Nothing runs until `startSync`.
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

// Small per-account notes kept on this device.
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
// Only what's new each time: pomodoros finished here since the last upload, and
// ones that reached the server since the last download (by when they reached it,
// since an offline device uploads old pomodoros late). Both sides skip ids they
// already have, so overlapping a little is harmless, and both cursors back off
// a minute to allow for clocks and slow commits.

interface HistoryEntry {
	id: string;
	startedAt: string | null;
	completedAt: string;
	durationMs: number;
	overtimeMs: number;
	taskId: number | null;
	taskName: string | null;
}

interface HistoryCursor {
	/** This device's clock when the last upload began: pomodoros since then aren't uploaded yet. */
	uploadedFrom: number;
	/** The newest `synced_at` downloaded, or null before the first download. */
	downloadedTo: string | null;
}

const OVERLAP_MS = 60_000;
const PAGE = 1000;
const historyQueue = serial();

function syncHistory() {
	return historyQueue(async () => {
		const userId = account.user?.id;
		if (!userId) return;
		const cursor = loadJson<HistoryCursor>("history", { uploadedFrom: 0, downloadedTo: null });
		const startedAt = Date.now();

		const local = await invoke<HistoryEntry[]>("get_history");
		const toUpload = local
			.filter((e) => Date.parse(e.completedAt) >= cursor.uploadedFrom - OVERLAP_MS)
			.filter((e) => e.durationMs > 0 && e.durationMs <= 24 * 3600_000)
			.map(toPomodoroRow);
		for (let i = 0; i < toUpload.length; i += 500) {
			const { error } = await supabase
				.from("pomodoros")
				.upsert(toUpload.slice(i, i + 500), { onConflict: "user_id,id", ignoreDuplicates: true });
			if (error) throw error;
		}

		// In pages, ordered by (synced_at, id): many rows can share a synced_at.
		let downloadedTo = cursor.downloadedTo;
		const since = downloadedTo && new Date(Date.parse(downloadedTo) - OVERLAP_MS).toISOString();
		let after: Tables<"pomodoros"> | undefined;
		for (;;) {
			let query = supabase.from("pomodoros").select("*").order("synced_at").order("id").limit(PAGE);
			if (after) {
				query = query.or(
					`synced_at.gt.${after.synced_at},and(synced_at.eq.${after.synced_at},id.gt.${after.id})`,
				);
			} else if (since) {
				query = query.gte("synced_at", since);
			}
			const { data, error } = await query;
			if (error) throw error;
			await mergeRemotePomodoros(data);
			after = data.at(-1) ?? after;
			if (data.length < PAGE) break;
		}
		if (after) downloadedTo = after.synced_at;

		// Not if signed out meanwhile: that removes the account's notes here.
		if (account.user?.id === userId) {
			saveJson("history", { uploadedFrom: startedAt, downloadedTo } satisfies HistoryCursor);
		}
	});
}

const toPomodoroRow = (e: HistoryEntry): TablesInsert<"pomodoros"> => ({
	id: e.id,
	started_at: e.startedAt,
	completed_at: e.completedAt,
	duration_ms: e.durationMs,
	overtime_ms: Math.min(Math.max(e.overtimeMs ?? 0, 0), e.durationMs),
	task_id: e.taskId,
	task_name: e.taskName,
});

function mergeRemotePomodoros(rows: Tables<"pomodoros">[]) {
	const entries: HistoryEntry[] = rows.map((r) => ({
		id: r.id,
		startedAt: r.started_at,
		completedAt: r.completed_at,
		durationMs: r.duration_ms,
		overtimeMs: r.overtime_ms,
		taskId: r.task_id,
		taskName: r.task_name,
	}));
	return entries.length ? invoke("history_merge", { entries }) : Promise.resolve();
}

// --- Purchases ----------------------------------------------------------------

const purchaseQueue = serial();

/** Makes this device own what the account owns. */
function syncPurchases() {
	return purchaseQueue(async () => {
		if (!account.user) return;
		const { data, error } = await supabase.from("purchases").select("item_id, price, purchased_at");
		if (error) throw error;
		const purchases = data.map((r) => ({ itemId: r.item_id, price: r.price, purchasedAt: r.purchased_at }));
		await invoke("set_purchases", { purchases });
	});
}

/** Buys an item for the account. Throws a readable message if it can't. */
export async function buyForAccount(itemId: string) {
	const { error } = await supabase.rpc("buy_item", { item: itemId });
	if (error) throw new Error(error.message);
	await syncPurchases();
}

// --- Tasks ----------------------------------------------------------------------
// The task store saves what sync knows (see taskMerge.ts) together with the
// tasks, so this only works out what to send and what to apply.

const taskQueue = serial();

/** Waits for the tasks to load and ties their sync state to the account. False when signed out. */
/**
 * Whether the task list belongs to the signed-in account yet. Until the
 * first download after signing in joins them (see downloadTasks), uploads
 * and other devices' changes wait: that join puts this device's tasks after
 * the account's.
 */
async function tasksForAccount(): Promise<boolean> {
	await taskStore.ready;
	return !!account.user && taskStore.sync.userId === account.user.id;
}

function uploadTasks() {
	return taskQueue(async () => {
		if (!(await tasksForAccount())) return;
		const { synced, deleted } = taskStore.sync;
		const { upserts, deletes } = localChanges($state.snapshot(taskStore.tasks), synced, new Set(deleted));
		if (!upserts.length && !deletes.length) return;
		// Deletions first: a duplicate calendar task folded into another must be
		// gone before the combined count arrives, or a device still holding the
		// duplicate would fold it in again.
		if (deletes.length) {
			const { error } = await supabase
				.from("tasks")
				.update({ deleted_at: new Date().toISOString() })
				.in("id", deletes);
			if (error) throw error;
		}
		// Edits leave the server's deletion mark alone, so a task deleted on
		// another device stays deleted. Only tasks new to the server from here
		// (added, or back from an undo) clear it. Sent apart: supabase-js fills
		// a field missing from some rows with null.
		const added = upserts.filter((r) => !synced[r.id]).map((r) => ({ ...r, deleted_at: null }));
		const edited = upserts.filter((r) => synced[r.id]);
		for (const rows of [added, edited]) {
			if (!rows.length) continue;
			const { error } = await supabase.from("tasks").upsert(rows, { onConflict: "user_id,id" });
			if (error) throw error;
		}
		// Read the state again: the list may have changed while uploading.
		const now = taskStore.sync;
		await taskStore.applySync({
			...now,
			synced: afterUpload(now.synced, upserts, deletes),
			deleted: now.deleted.filter((id) => !deletes.includes(id)),
		});
		succeeded();
	});
}

/** Merges rows from the server into the list. */
async function applyTaskRows(rows: TaskRow[]) {
	if (!(await tasksForAccount())) return;
	const sync = taskStore.sync;
	const merged = mergeRemote($state.snapshot(taskStore.tasks), sync.synced, rows, new Set(sync.deleted));
	// Deleted on the server already: nothing left to upload for those.
	const deletedThere = new Set(rows.filter((r) => r.deleted_at).map((r) => r.id));
	const deleted = [...sync.deleted.filter((id) => !deletedThere.has(id)), ...merged.dropped];
	await taskStore.applySync({ ...sync, synced: merged.snapshot, deleted }, merged.changed ? merged.tasks : undefined);
}

function downloadTasks() {
	return taskQueue(async () => {
		await taskStore.ready;
		const userId = account.user?.id;
		if (!userId) return;
		const { data, error } = await supabase.from("tasks").select("*");
		if (error) throw error;
		if (account.user?.id !== userId) return;
		if (taskStore.sync.userId !== userId) {
			// Just signed in: the account's tasks, then this device's after them.
			// (Deletions made signed out aren't the account's to make.)
			const joined = appendToAccount($state.snapshot(taskStore.tasks), data);
			await taskStore.applySync({ userId, synced: joined.snapshot, deleted: [] }, joined.tasks);
		} else {
			await applyTaskRows(data);
		}
	}).then(() => uploadTasks());
}

// --- Settings -------------------------------------------------------------------

const settingsQueue = serial();
/**
 * The synced settings as the server has them, to spot changes made here; null
 * when it has none. Unknown (undefined) until the first download after signing
 * in: nothing is uploaded before then.
 */
let settingsOnServer: Partial<Settings> | null | undefined;

function withoutDeviceSettings(data: Partial<Settings>): Partial<Settings> {
	const shared = { ...data };
	for (const key of DEVICE_SETTINGS) delete shared[key];
	return shared;
}
const sharedSettings = () => withoutDeviceSettings($state.snapshot(settings));
/**
 * Whether settings here differ from the server's (changes still to upload).
 * Reads the settings first, so an effect calling this always tracks them.
 */
function settingsChangedHere() {
	const here = stable(sharedSettings());
	return settingsOnServer !== undefined && here !== stable(settingsOnServer);
}

/**
 * Takes the server's settings, except ones changed here and not uploaded yet:
 * those are newer, and go up next. (So the echo of this device's own upload
 * can't undo a change made since.)
 */
function applySettings(data: Partial<Settings>) {
	const incoming = withoutDeviceSettings(data);
	const before = settingsOnServer ?? {};
	const here = sharedSettings();
	const taken = Object.fromEntries(
		Object.entries(incoming).filter(
			([key]) => settingsOnServer === undefined || stable(here[key as keyof Settings]) === stable(before[key as keyof Settings]),
		),
	);
	Object.assign(settings, taken);
	settingsOnServer = incoming;
}

function uploadSettings() {
	return settingsQueue(async () => {
		if (!account.user || !settingsChangedHere()) return;
		const data = sharedSettings();
		// What the server will have; its echo then finds nothing to change.
		// (If this fails, "settingsPending" makes the retry upload again.)
		settingsOnServer = data;
		const { error } = await supabase.from("settings").upsert({ data: data as NonNullable<Json> }, { onConflict: "user_id" });
		if (error) throw error;
		saveJson("settingsPending", false);
		succeeded();
	});
}

/** On sign-in: the account's settings win, unless this device has changes it couldn't upload. */
function downloadSettings() {
	return settingsQueue(async () => {
		const { data, error } = await supabase.from("settings").select("data").maybeSingle();
		if (error) throw error;
		const remote = data?.data as Partial<Settings> | undefined;
		if (remote && !loadJson("settingsPending", false)) {
			settingsOnServer = undefined; // all of the account's win
			applySettings(remote);
		} else {
			settingsOnServer = remote ? withoutDeviceSettings(remote) : null;
		}
	}).then(() => uploadSettings());
}

// --- Timer ----------------------------------------------------------------------

const timerQueue = serial();
/**
 * The timer as the server has it (as `stable` JSON), to spot local changes;
 * null when it has none. Unknown (undefined) until the first download after
 * signing in: nothing is uploaded before then.
 */
let timerOnServer: string | null | undefined;

/**
 * When this device's timer last changed (by anyone's hand), signed in or not:
 * on sign-in, the newer of it and the account's wins. Device-wide, unlike the
 * per-account notes, so changes made signed out count.
 */
const TIMER_CHANGED_AT = "pomodorable.timerChangedAt";
let timerSeen: string | undefined;

async function noteTimerChange() {
	const key = stable(await invoke<NonNullable<Json>>("timer_get_synced"));
	if (timerSeen !== undefined && key !== timerSeen) localStorage.setItem(TIMER_CHANGED_AT, String(Date.now()));
	timerSeen = key;
}

function uploadTimerIfChanged() {
	return timerQueue(async () => {
		if (!account.user || timerOnServer === undefined) return;
		const data = await invoke<NonNullable<Json>>("timer_get_synced");
		const key = stable(data);
		if (key === timerOnServer) return;
		const { error } = await supabase
			.from("timer_state")
			.upsert({ data, device_id: DEVICE_ID }, { onConflict: "user_id" });
		if (error) throw error;
		timerOnServer = key;
		succeeded();
	});
}

async function applyTimer(data: Json) {
	await invoke("timer_apply_synced", { synced: data });
	// The timer as it is now, which is what the server has.
	timerOnServer = stable(await invoke<Json>("timer_get_synced"));
}

/**
 * Another device changed the timer: take the server's timer, not the one in
 * the announcement. When two devices change it at once, each hears of the
 * other's change, and only the server knows which came last. (This waits
 * behind any upload of ours, so it sees the result.)
 */
function followServerTimer() {
	return timerQueue(async () => {
		const { data, error } = await supabase.from("timer_state").select("data, device_id").maybeSingle();
		if (error) throw error;
		if (!data) return;
		if (data.device_id === DEVICE_ID) timerOnServer = stable(data.data); // ours won
		else await applyTimer(data.data);
	});
}

/** On sign-in: whichever timer changed last wins. */
function downloadTimer() {
	return timerQueue(async () => {
		const { data, error } = await supabase.from("timer_state").select("data, updated_at").maybeSingle();
		if (error) throw error;
		const localChangedAt = Number(localStorage.getItem(TIMER_CHANGED_AT) ?? 0);
		if (data && Date.parse(data.updated_at) > localChangedAt) await applyTimer(data.data);
		else timerOnServer = data ? stable(data.data) : null;
	}).then(() => uploadTimerIfChanged());
}

// --- Retrying ------------------------------------------------------------------
// Anything that fails is retried by syncing everything again, waiting twice as
// long after each failure in a row (from about 2 s up to 5 minutes, with some
// jitter so devices don't retry in lockstep). A full sync that works resets it.

const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 5 * 60_000;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let failuresInARow = 0;

/** The wait before the next retry: doubles each time, up to the maximum, ±20%. */
export function nextRetryDelay(failuresInARow: number, random = Math.random()): number {
	const base = Math.min(RETRY_FIRST_MS * 2 ** failuresInARow, RETRY_MAX_MS);
	return Math.round(base * (0.8 + 0.4 * random));
}

function scheduleRetry() {
	if (retryTimer !== undefined || !account.user) return; // one retry pending at a time
	const delay = nextRetryDelay(failuresInARow++);
	retryTimer = setTimeout(() => {
		retryTimer = undefined;
		if (account.user) syncAll();
	}, delay);
}

function stopRetrying() {
	clearTimeout(retryTimer);
	retryTimer = undefined;
	failuresInARow = 0;
}

// --- Running --------------------------------------------------------------------

/** Everything, both ways. */
async function syncAll() {
	syncStatus.state = "syncing";
	try {
		await syncHistory();
		await Promise.all([syncPurchases(), downloadSettings(), downloadTimer(), downloadTasks()]);
		stopRetrying();
		succeeded();
	} catch (e) {
		failed(e);
	}
}

/** Other devices' changes, as they happen. Returns a function that unsubscribes. */
function subscribe(userId: string): () => void {
	const filter = `user_id=eq.${userId}`;
	const channel = supabase
		.channel(`user:${userId}`)
		.on("postgres_changes", { event: "*", schema: "public", table: "tasks", filter }, (payload) => {
			if ("id" in payload.new) taskQueue(() => applyTaskRows([payload.new as TaskRow])).catch(failed);
		})
		.on("postgres_changes", { event: "INSERT", schema: "public", table: "pomodoros", filter }, (payload) => {
			const row = payload.new as Tables<"pomodoros">;
			historyQueue(async () => {
				if (account.user) await mergeRemotePomodoros([row]);
			}).catch(failed);
		})
		.on("postgres_changes", { event: "*", schema: "public", table: "purchases", filter }, () => {
			syncPurchases().catch(failed);
		})
		.on("postgres_changes", { event: "*", schema: "public", table: "settings", filter }, (payload) => {
			const row = payload.new as Partial<Tables<"settings">>;
			const data = row.data as Partial<Settings> | undefined;
			if (data) settingsQueue(async () => applySettings(data)).catch(failed);
		})
		.on("postgres_changes", { event: "*", schema: "public", table: "timer_state", filter }, (payload) => {
			const row = payload.new as Partial<Tables<"timer_state">>;
			if (row.device_id && row.device_id !== DEVICE_ID) followServerTimer().catch(failed);
		})
		.subscribe((status) => {
			// After a dropped connection, catch up on anything missed.
			if (status === "SUBSCRIBED" && syncStatus.state === "offline") syncAll().catch(failed);
			if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") syncStatus.state = "offline";
		});
	return () => void supabase.removeChannel(channel);
}

/** Starts syncing for whoever is signed in, now and later. Returns a function that stops it all. */
export function startSync(): () => void {
	forgetOldRecords();
	let stopped = false;
	const stops: (() => void)[] = [watchAccount()];
	const listening = (unlisten: Promise<() => void>) =>
		unlisten.then((stop) => (stopped ? stop() : stops.push(stop)), console.error);
	let unsubscribe: (() => void) | null = null;
	let taskUploadTimer: ReturnType<typeof setTimeout> | undefined;

	stops.push(
		$effect.root(() => {
			// For each account signed in: subscribe, and sync everything once.
			let syncedUserId: string | null = null;
			$effect(() => {
				const userId = account.user?.id ?? null;
				if (userId === syncedUserId) return;
				syncedUserId = userId;
				settingsOnServer = undefined;
				timerOnServer = undefined;
				stopRetrying();
				unsubscribe?.();
				unsubscribe = null;
				if (!userId) {
					syncStatus.state = "off";
					return;
				}
				unsubscribe = subscribe(userId);
				syncAll();
			});

			// Settings go up shortly after they change.
			let settingsTimer: ReturnType<typeof setTimeout> | undefined;
			$effect(() => {
				if (!account.user || !settingsChangedHere()) return;
				saveJson("settingsPending", true);
				clearTimeout(settingsTimer);
				settingsTimer = setTimeout(() => uploadSettings().catch(failed), 800);
			});
			return () => clearTimeout(settingsTimer);
		}),
	);

	// Tasks go up shortly after each change here (coalesced).
	taskStore.onLocalChange = () => {
		if (!account.user) return;
		clearTimeout(taskUploadTimer);
		taskUploadTimer = setTimeout(() => uploadTasks().catch(failed), 400);
	};

	// The timer, and pomodoros finished here, go up right away.
	noteTimerChange().catch(console.error);
	listening(
		listen("timer-state", () => {
			noteTimerChange().catch(console.error);
			uploadTimerIfChanged().catch(failed);
		}),
	);
	listening(listen("pomodoro-completed", () => account.user && syncHistory().catch(failed)));

	// Back online, retry now rather than waiting out the backoff.
	const onOnline = () => {
		if (!account.user) return;
		stopRetrying();
		syncAll();
	};
	window.addEventListener("online", onOnline);

	return () => {
		stopped = true;
		stops.forEach((stop) => stop());
		unsubscribe?.();
		stopRetrying();
		clearTimeout(taskUploadTimer);
		taskStore.onLocalChange = null;
		window.removeEventListener("online", onOnline);
		syncStatus.state = "off";
	};
}

// --- Signing out ----------------------------------------------------------------

/**
 * Signs out of the account on this device and takes its tasks, history and
 * purchases off the device (they stay in the account). First it uploads what
 * it can; if changes still haven't reached the server (offline, say), it
 * doesn't sign out unless `anyway`, and returns how many there are. Returns 0
 * once signed out.
 */
export async function signOutOfAccount({ anyway = false } = {}): Promise<number> {
	const userId = account.user?.id;
	if (!userId) return 0;
	account.busy = true;
	account.error = null;
	try {
		if (!anyway) {
			await Promise.all([uploadTasks(), syncHistory(), uploadSettings()]).catch(() => {});
			const unsynced = await unsyncedChanges();
			if (unsynced > 0) return unsynced;
		}
		if (!(await endSession())) return 0;
		// Let sync jobs already under way finish before clearing, or one could
		// put the account's data back afterwards. (Later ones see no account.)
		await Promise.all([taskQueue, historyQueue, purchaseQueue].map((queue) => queue(async () => {})));
		await taskStore.clear();
		await invoke("history_clear");
		await invoke("set_purchases", { purchases: [] });
		const prefix = `pomodorable.sync.${userId}.`;
		Object.keys(localStorage)
			.filter((key) => key.startsWith(prefix))
			.forEach((key) => localStorage.removeItem(key));
		return 0;
	} finally {
		account.busy = false;
	}
}

/** Changes made here that haven't reached the server: tasks, pomodoros, and settings (as one). */
async function unsyncedChanges(): Promise<number> {
	const { synced, deleted } = taskStore.sync;
	const tasks = localChanges($state.snapshot(taskStore.tasks), synced, new Set(deleted));
	const { uploadedFrom } = loadJson<HistoryCursor>("history", { uploadedFrom: 0, downloadedTo: null });
	const history = (await invoke<HistoryEntry[]>("get_history")).filter(
		(e) => Date.parse(e.completedAt) > uploadedFrom,
	);
	return tasks.upserts.length + tasks.deletes.length + history.length + (settingsChangedHere() ? 1 : 0);
}

/** Removes what older versions kept in localStorage for task sync (it's in the tasks file now). */
function forgetOldRecords() {
	for (const key of Object.keys(localStorage)) {
		if (key === "pomodorable.sync.pendingDeletes" || /^pomodorable\.sync\.[^.]+\.tasks$/.test(key)) {
			localStorage.removeItem(key);
		}
	}
}
