import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { settings, type Settings } from "../appSettings.svelte";
import { getHistory, type HistoryEntry } from "../stats";
import { LOCAL, loadProfile, removeProfile, taskStore, type ProfileData } from "../taskStore.svelte";
import { account, endSession, watchAccount } from "./account.svelte";
import type { Json, Tables } from "./database.types";
import { appendTasks, stable, type SyncRecord, type Value } from "./replica";
import { supabase } from "./supabase";

/**
 * Keeps a signed-in user's devices in step.
 *
 * Everything lives on the device first, in the profile in use: "local" while
 * signed out, the account's own while signed in (see profile.rs). Syncing is
 * one loop: send this device's changes, then take everything the account has
 * changed since last time, and merge (see replica.ts: the merge doesn't care
 * about order, so retries and repeats are harmless). Live updates from the
 * server only say "go sync"; they carry nothing that's applied directly.
 *
 * What syncs: tasks, synced settings and the timer as records; pomodoro
 * history (XP comes from it) by id; purchases, which only the server makes.
 *
 * Signing in adds the signed-out tasks and pomodoros to the account. Signing
 * out switches back to the signed-out profile and deletes the account's data
 * from the device. A session that just ends (it expired, say) switches back
 * too, but keeps the account's data for when it signs in again.
 */

export const syncStatus: {
	state: "off" | "syncing" | "synced" | "retrying" | "offline";
	lastSyncedAt: number | null;
} = $state({ state: "off", lastSyncedAt: null });

/** Settings that stay on each device instead of syncing. */
// The sound too: system sounds differ from one OS to another.
const DEVICE_SETTINGS: (keyof Settings)[] = ["startOnLaunch", "showInMenuBar", "sound", "soundVolume", "discordPresence"];

const SETTINGS = "settings";
const TIMER = "timer";

// --- Settings and the timer --------------------------------------------------
// Both belong to the device, as before, and are mirrored in the profile's
// records, stamped when they change here. Records from the account that are
// newer are applied to the device.

function sharedSettings(): Record<string, Value> {
	const shared: Record<string, unknown> = { ...$state.snapshot(settings) };
	for (const key of DEVICE_SETTINGS) delete shared[key];
	return shared as Record<string, Value>;
}

/**
 * Records a device-wide record in the profile. The first time, as old as can
 * be: the account's own win over what a device happened to have. Returns
 * whether it changed.
 */
function put(kind: string, values: Record<string, Value>): boolean {
	const replica = taskStore.data.replica;
	return replica.get(kind, kind) ? replica.set(kind, kind, values) : replica.seed(kind, kind, values);
}

/** Records the device's synced settings. */
function recordSettings(): boolean {
	return put(SETTINGS, sharedSettings());
}

/**
 * Records the device's timer. Signed in, only right after taking in the
 * account's changes: a device's timer can change by itself (restored at
 * launch, or a phase ending after sleep), from a state other devices have
 * long moved on from, and recording that as new would undo what they did.
 */
async function recordTimer(): Promise<boolean> {
	const replica = taskStore.data.replica;
	const stamp = () => replica.get(TIMER, TIMER)?.fields.state?.t;
	const before = stamp();
	const timer = await invoke<Value>("timer_get_synced");
	// If another device's timer arrived while this one's was being read, this
	// device is about to take it: recording the old one now would undo it.
	return !applyingTimer && stamp() === before && put(TIMER, { state: timer });
}

/** Whether the device's timer differs from the one recorded. */
async function timerChangedHere(): Promise<boolean> {
	const recorded = taskStore.data.replica.value(TIMER, TIMER, "state");
	return stable(recorded ?? null) !== stable(await invoke<Value>("timer_get_synced"));
}

/** Set while a timer from another device is being applied here. */
let applyingTimer = false;

/** Applies the profile's settings and timer records to the device. */
async function applyDeviceState(changed: Set<string>) {
	const replica = taskStore.data.replica;
	if (changed.has(SETTINGS)) {
		const fields = replica.get(SETTINGS, SETTINGS)?.fields ?? {};
		const values = Object.fromEntries(
			Object.entries(fields)
				.filter(([key]) => key in settings && !DEVICE_SETTINGS.includes(key as keyof Settings))
				.map(([key, field]) => [key, field.v]),
		);
		if (stable({ ...sharedSettings(), ...values }) !== stable(sharedSettings())) Object.assign(settings, values);
	}
	if (changed.has(TIMER)) {
		applyingTimer = true;
		try {
			const state = replica.value(TIMER, TIMER, "state");
			if (state && stable(state) !== stable(await invoke<Value>("timer_get_synced"))) {
				await invoke("timer_apply_synced", { synced: state });
			}
		} finally {
			applyingTimer = false;
		}
	}
}

// --- Syncing --------------------------------------------------------------------

type PomodoroRow = Omit<Tables<"pomodoros">, "user_id" | "seq">;
interface Pulled {
	records: SyncRecord[];
	pomodoros: PomodoroRow[];
	purchases: unknown[];
	cursor: number;
	more: boolean;
}

const toRow = (e: HistoryEntry): PomodoroRow => ({
	id: e.id,
	started_at: e.startedAt ?? null,
	completed_at: e.completedAt,
	duration_ms: e.durationMs,
	overtime_ms: e.overtimeMs ?? 0,
	task_id: e.taskId,
	task_name: e.taskName,
});
const fromRow = (r: PomodoroRow): HistoryEntry => ({
	id: r.id,
	startedAt: r.started_at,
	completedAt: r.completed_at,
	durationMs: r.duration_ms,
	overtimeMs: r.overtime_ms,
	taskId: r.task_id,
	taskName: r.task_name,
});

/** One round: send what changed here, take what changed in the account. */
async function syncOnce() {
	const profile = account.user?.id;
	if (!profile || taskStore.profile !== profile) return;
	const data = taskStore.data;
	const stillHere = () => taskStore.profile === profile && taskStore.data === data;

	// Edits not saved yet count first.
	await taskStore.save();
	if (recordSettings()) await taskStore.persist();

	const { records, token } = data.replica.outbox();
	if (records.length) {
		const { error } = await supabase.rpc("push_records", { rows: records as unknown as Json });
		if (error) throw error;
		data.replica.confirm(token);
	}

	// A failure here doesn't stop the download below; the sync still fails
	// after it, so it's retried.
	let pushFailed: unknown = null;
	await pushPomodoros(profile, data).catch((error) => (pushFailed = error));

	for (let more = true; more; ) {
		const { data: reply, error } = await supabase.rpc("pull_changes", { after: data.cursor });
		if (error) throw error;
		if (!stillHere()) return;
		const page = reply as unknown as Pulled;
		const changed = taskStore.merge(profile, page.records);
		if (changed) await applyDeviceState(changed);
		if (page.pomodoros.length) {
			await invoke("history_merge", { profile, entries: page.pomodoros.map(fromRow) });
			for (const p of page.pomodoros) data.uploaded.add(p.id);
		}
		if (page.purchases.length) await refreshPurchases(profile);
		data.cursor = page.cursor;
		more = page.more;
	}
	if (!stillHere()) return;
	// Only now, with the account's data all here, can what was made signed
	// out be told apart from what the account has already.
	if (await addSignedOutData(profile)) again = true;
	// The timer, now that this device has the account's latest.
	if (await recordTimer()) again = true;
	await taskStore.persist();
	if (pushFailed) throw pushFailed;
}

/** Sends pomodoros the account doesn't have yet. */
async function pushPomodoros(profile: string, data: ProfileData) {
	const history = await getHistory(profile);
	const fresh = history.filter((e) => !data.uploaded.has(e.id));
	// Batches small enough that reading them back by id fits in a URL.
	for (let i = 0; i < fresh.length; i += 50) {
		const batch = fresh.slice(i, i + 50);
		const { error } = await supabase.rpc("push_pomodoros", { rows: batch.map(toRow) as unknown as Json });
		if (error) throw error;
		// The server keeps the first copy of each: take its copies, in case
		// another device's got there first.
		const ids = batch.map((e) => e.id);
		const { data: kept, error: readError } = await supabase.from("pomodoros").select("*").in("id", ids);
		if (readError) throw readError;
		await invoke("history_merge", { profile, entries: kept.map(fromRow) });
		for (const id of ids) data.uploaded.add(id);
	}
}

/** The account's purchases, all of them (only the server makes them). */
async function refreshPurchases(profile: string) {
	const { data, error } = await supabase.from("purchases").select("item_id, price, purchased_at");
	if (error) throw error;
	const purchases = data.map((r) => ({ itemId: r.item_id, price: r.price, purchasedAt: r.purchased_at }));
	await invoke("set_purchases", { profile, purchases });
}

/** Changes here the account hasn't got yet. */
async function unsyncedChanges(): Promise<number> {
	const profile = taskStore.profile;
	if (!profile || profile === LOCAL) return 0;
	const history = await getHistory(profile);
	const data = taskStore.data;
	return data.replica.pendingCount + history.filter((e) => !data.uploaded.has(e.id)).length;
}

// One sync at a time; asking during one runs another right after it.
let running: Promise<void> | null = null;
let again = false;
let soon: ReturnType<typeof setTimeout> | undefined;

/** Syncs now (or right after the sync under way). Resolves when it's done; throws if it failed. */
function syncNow(): Promise<void> {
	clearTimeout(soon);
	if (!account.user) return Promise.resolve();
	if (running) {
		again = true;
		return running;
	}
	syncStatus.state = navigator.onLine ? "syncing" : "offline";
	running = (async () => {
		do {
			again = false;
			await syncOnce();
		} while (again);
	})()
		.then(succeeded, (error) => {
			failed(error);
			throw error;
		})
		.finally(() => (running = null));
	return running;
}

/** Syncs shortly, gathering changes made in quick succession into one round. */
function syncSoon(ms = 300) {
	clearTimeout(soon);
	soon = setTimeout(() => syncNow().catch(() => {}), ms);
}

// --- Retrying ------------------------------------------------------------------
// A failed sync is tried again, waiting twice as long after each failure in a
// row (from about 2 s up to 5 minutes, with some jitter so devices don't retry
// in lockstep). A sync that works resets it.

const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 5 * 60_000;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let failuresInARow = 0;

/** The wait before the next retry: doubles each time, up to the maximum, ±20%. */
export function nextRetryDelay(failuresInARow: number, random = Math.random()): number {
	const base = Math.min(RETRY_FIRST_MS * 2 ** failuresInARow, RETRY_MAX_MS);
	return Math.round(base * (0.8 + 0.4 * random));
}

function succeeded() {
	clearTimeout(retryTimer);
	retryTimer = undefined;
	failuresInARow = 0;
	if (account.user) syncStatus.state = "synced";
	syncStatus.lastSyncedAt = Date.now();
}

function failed(error: unknown) {
	console.error("Sync failed:", error);
	if (!account.user) return;
	syncStatus.state = navigator.onLine ? "retrying" : "offline";
	if (retryTimer !== undefined) return;
	retryTimer = setTimeout(() => {
		retryTimer = undefined;
		syncNow().catch(() => {});
	}, nextRetryDelay(failuresInARow++));
}

// --- Signing in and out ----------------------------------------------------------

// Profile switches happen one at a time, in order.
let switching: Promise<unknown> = Promise.resolve();
const inTurn = <T>(task: () => Promise<T>): Promise<T> => {
	const result = switching.then(task);
	switching = result.catch(() => {});
	return result;
};

/** Signed in: the account's profile, with anything made signed out added to it. Signed out: "local". */
function followAccount(userId: string | null) {
	return inTurn(async () => {
		await taskStore.ready;
		const target = userId ?? LOCAL;
		if (taskStore.profile !== target) {
			await running?.catch(() => {});
			if (userId && taskStore.profile === LOCAL) await taskStore.save();
			await taskStore.use(target);
			// The account's timer, if it has one, over whatever this device's
			// timer was doing: the account's may be running on another device.
			if (userId) await applyDeviceState(new Set([TIMER]));
		}
		if (userId) syncNow().catch(() => {});
	});
}

/**
 * Moves what was made signed out into the account: tasks after the account's,
 * pomodoros, and settings and timer changes newer than the account's. Then
 * empties the signed-out profile. Run after a full download from the account,
 * so tasks it has already aren't added again. Safe to repeat if interrupted:
 * nothing is added twice. Returns whether there was anything.
 */
async function addSignedOutData(userId: string): Promise<boolean> {
	const local = await loadProfile(LOCAL);
	const history = await getHistory(LOCAL);
	if (local.replica.all("task").length === 0 && history.length === 0 && !local.replica.get(SETTINGS, SETTINGS)) {
		return false;
	}
	const changed = taskStore.change(userId, (replica) => {
		appendTasks(replica, local.replica);
		// Settings changed signed out carry over; the timer doesn't (see followAccount).
		return replica.merge(local.replica.all(SETTINGS), { upload: true });
	});
	if (!changed) return false;
	await applyDeviceState(changed);
	if (history.length) await invoke("history_merge", { profile: userId, entries: history });
	await taskStore.refresh();
	await taskStore.persist();
	await removeProfile(LOCAL);
	return true;
}

/**
 * Signs out: sends what hasn't synced yet, then switches to the signed-out
 * profile and deletes the account's data from this device (it stays in the
 * account). Unless `anyway`, if some changes couldn't be sent it stops and
 * returns how many, for the user to decide. Returns 0 when signed out.
 */
export async function signOutOfAccount({ anyway = false } = {}): Promise<number> {
	const userId = account.user?.id;
	if (!userId) return 0;
	account.busy = true;
	account.error = null;
	try {
		if (!anyway) {
			await syncNow().catch(() => {});
			const unsynced = await unsyncedChanges();
			if (unsynced > 0) return unsynced;
		}
		if (!(await endSession())) return 0;
		await followAccount(null);
		await inTurn(() => removeProfile(userId));
		return 0;
	} catch (e) {
		account.error = e instanceof Error ? e.message : String(e);
		return 0;
	} finally {
		account.busy = false;
	}
}

/** Buys an item for the account. Throws a readable message if it can't. */
export async function buyForAccount(itemId: string) {
	const { error } = await supabase.rpc("buy_item", { item: itemId });
	if (error) throw new Error(error.message);
	await syncNow().catch(() => {});
}

// --- Running --------------------------------------------------------------------

/** Starts syncing (and following sign-ins and sign-outs). Returns a function that stops it. */
export function startSync(): () => void {
	const stops: (() => void)[] = [watchAccount()];
	let unsubscribe: (() => void) | undefined;

	stops.push(
		$effect.root(() => {
			// Only the account, not each refreshed copy of its user (every hour):
			// those would rebuild the live channel for nothing, and break it.
			const accountId = $derived(account.user === undefined ? undefined : (account.user?.id ?? null));

			// Follow the account: switch profiles, and hear about the account's changes live.
			$effect(() => {
				const userId = accountId;
				if (userId === undefined) return;
				followAccount(userId).catch(console.error);
				syncStatus.state = userId ? "syncing" : "off";
				if (!userId) return;
				const filter = `user_id=eq.${userId}`;
				const channel = supabase.channel(`sync-${userId}`);
				for (const table of ["records", "pomodoros", "purchases"]) {
					channel.on("postgres_changes", { event: "*", schema: "public", table, filter }, () => syncSoon(100));
				}
				channel.subscribe();
				unsubscribe = () => supabase.removeChannel(channel);
				return () => {
					unsubscribe?.();
					unsubscribe = undefined;
					clearTimeout(retryTimer);
					retryTimer = undefined;
					failuresInARow = 0;
				};
			});

			// Settings changed here: record them (signed in or not), and send them.
			$effect(() => {
				sharedSettings(); // track every synced setting
				if (taskStore.profile === null || !recordSettings()) return;
				taskStore.persist();
				syncSoon();
			});
		}),
	);

	taskStore.onLocalChange = () => syncSoon();
	const listening = (unlisten: Promise<() => void>) => unlisten.then((stop) => stops.push(stop));
	listening(
		listen("timer-state", async () => {
			if (taskStore.profile === null) return;
			if (taskStore.profile !== LOCAL) {
				// Recorded by the sync, after it's taken in the account's changes.
				if (await timerChangedHere()) syncSoon(0);
			} else if (await recordTimer()) {
				taskStore.persist();
			}
		}),
	);
	listening(listen("pomodoro-completed", () => syncSoon(0)));
	const online = () => syncNow().catch(() => {});
	window.addEventListener("online", online);
	stops.push(() => window.removeEventListener("online", online));

	return () => {
		taskStore.onLocalChange = null;
		unsubscribe?.();
		clearTimeout(soon);
		clearTimeout(retryTimer);
		stops.forEach((stop) => stop());
	};
}
