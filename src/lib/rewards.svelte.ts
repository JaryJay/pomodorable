import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { settings } from "./appSettings.svelte";
import { account } from "./sync/account.svelte";
import { buyForAccount } from "./sync/engine.svelte";
import { supabase } from "./sync/supabase";

/**
 * Rewards: XP comes only from finished pomodoros (1 per focused minute, overtime
 * included, up to 180 per pomodoro; completing tasks earns nothing). Coins are
 * XP minus what's been spent. The Rust side (src-tauri/src/rewards.rs) works
 * both out from the pomodoro history.
 *
 * The shop's themes and backgrounds, what they look like and all prices come
 * from the server (shop_catalog), so things can be added or repriced without
 * an app update. Built into the app are only the free defaults and the sounds,
 * whose files ship with it. The server's items are kept on the device, so
 * owned ones still work offline; without a connection the shop sells nothing.
 */

export type ItemKind = "theme" | "background" | "sound";

/** What a theme or background looks like: a theme's colors, a background's CSS. */
export interface Look {
	/** A theme's palette, by shade ("50" to "950"). */
	colors?: Record<string, string>;
	/** A background's CSS background-image, and background-size if it needs one. */
	image?: string;
	size?: string;
}

export interface ShopItem {
	id: string;
	kind: ItemKind;
	name: string;
	/** The default of its kind: always owned, with or without the shop. */
	free?: boolean;
	/** What equipping sets: a theme or background name, or a sound name. */
	value: string;
	look?: Look;
	sort: number;
}

const SHADES = ["50", "100", "200", "300", "400", "500", "600", "700", "800", "900", "950"];

/** In the app's own CSS (:root and the #app background). */
const INDIGO: Look = { colors: Object.fromEntries(SHADES.map((s) => [s, `var(--color-indigo-${s})`])) };

const sound = (file: string, name: string, sort: number, free = false): ShopItem => ({
	id: `sound:${file}`,
	kind: "sound",
	name,
	free,
	value: `Pomodorable ${name}`,
	sort,
});

const BUILT_IN: ShopItem[] = [
	{ id: "theme:indigo", kind: "theme", name: "Indigo", free: true, value: "indigo", look: INDIGO, sort: 0 },
	{ id: "background:photo", kind: "background", name: "Mountains", free: true, value: "photo", sort: 0 },
	sound("marimba", "Marimba", 0, true),
	sound("kalimba", "Kalimba", 1),
	sound("woodblock", "Woodblock", 2),
	sound("chime", "Chime", 3),
	sound("bowl", "Bowl", 4),
];

const CACHE_KEY = "pomodorable.shopItems";

function cachedItems(): ShopItem[] {
	try {
		return JSON.parse(localStorage.getItem(CACHE_KEY) ?? "[]");
	} catch {
		return [];
	}
}

/**
 * The shop as the server last described it: its themes and backgrounds, and
 * what everything costs this account now (each paid item bought raises the
 * rest). Prices are null until loaded, or if they couldn't be.
 */
export const shop: { items: ShopItem[]; prices: Record<string, number> | null; unavailable: boolean } = $state({
	items: cachedItems(),
	prices: null,
	unavailable: false,
});

/** Everything in the shop, in order: the app's own items and the server's. */
export function catalog(): ShopItem[] {
	const builtIn = new Set(BUILT_IN.map((i) => i.id));
	return [...BUILT_IN, ...shop.items.filter((i) => !builtIn.has(i.id))].sort((a, b) => a.sort - b.sort);
}

/** Whether the app can show a look from the server (anything else is left out). */
function showable(kind: string, look: Look | null): boolean {
	if (kind === "theme") {
		return !!look?.colors && SHADES.every((s) => typeof look.colors![s] === "string" && CSS.supports("color", look.colors![s]));
	}
	if (kind === "background") {
		return (
			typeof look?.image === "string" &&
			CSS.supports("background-image", look.image) &&
			(look.size === undefined || CSS.supports("background-size", look.size))
		);
	}
	return false; // sounds need their files in the app
}

/** Asks the server what's in the shop and what it costs. */
export async function loadShop() {
	try {
		const { data, error } = await supabase.rpc("shop_catalog");
		if (error) throw error;
		shop.prices = Object.fromEntries(data.map((row) => [row.item_id, row.price]));
		shop.items = data
			.filter((row) => showable(row.kind, row.look as Look | null))
			.map((row) => ({
				id: row.item_id,
				kind: row.kind as ItemKind,
				name: row.name,
				value: row.item_id.slice(row.item_id.indexOf(":") + 1),
				look: row.look as Look,
				sort: row.sort,
			}));
		localStorage.setItem(CACHE_KEY, JSON.stringify(shop.items));
		shop.unavailable = false;
	} catch (e) {
		console.error(e);
		shop.prices = null;
		shop.unavailable = true;
	}
}

/** The shop item for a sound name, if it's one of the app's own. */
export const soundItem = (name: string) => BUILT_IN.find((i) => i.kind === "sound" && i.value === name);

/** Whether a sound may be picked: system sounds always, the app's own once owned. */
export const soundAvailable = (name: string) => {
	const item = soundItem(name);
	return !item || owns(item);
};

export interface Wallet {
	xp: number;
	level: number;
	levelStartXp: number;
	nextLevelXp: number;
	coins: number;
	owned: string[];
}

/** The latest wallet from the Rust side (null until loaded). */
export const rewards: { wallet: Wallet | null } = $state({ wallet: null });

export const owns = (item: ShopItem) => !!item.free || !!rewards.wallet?.owned.includes(item.id);

/** XP a pomodoro of this length earns (mirrors xp_for in rewards.rs). */
export const xpFor = (durationMs: number) => Math.min(180, Math.max(0, Math.floor(durationMs / 60_000)));

export async function refreshWallet() {
	rewards.wallet = await invoke<Wallet>("get_wallet");
}

/** Buys an item; throws with a message the user can read if it can't. */
export async function buy(item: ShopItem) {
	// Purchases belong to the account: the server checks the price and coins.
	if (!account.user) throw new Error("Sign in (in Settings) to buy things.");
	await buyForAccount(item.id);
	await Promise.all([refreshWallet(), loadShop()]);
}

/**
 * The equipped item of a kind, falling back to the free one if it isn't
 * known here or (once the wallet's loaded) isn't owned.
 */
const equipped = (kind: ItemKind, value: string, checkOwned: boolean) => {
	const items = catalog();
	const item = items.find((i) => i.kind === kind && i.value === value);
	return item && (!checkOwned || owns(item)) ? item : items.find((i) => i.kind === kind && i.free)!;
};

/** Sets the accent colors to a theme's. */
function showTheme(item: ShopItem) {
	const style = document.documentElement.style;
	for (const shade of SHADES) style.setProperty(`--accent-${shade}`, item.look?.colors?.[shade] ?? `var(--color-indigo-${shade})`);
}

/** Puts a background behind an element (the app, or a preview in the shop). */
export function showBackground(element: HTMLElement, item: ShopItem) {
	element.dataset.bg = item.look ? "" : item.value; // the app's own, in its CSS
	element.style.backgroundImage = item.look?.image ?? "";
	element.style.backgroundSize = item.look?.size ?? "";
}

/**
 * Keeps the wallet current and shows the equipped theme and background.
 * Returns a function that stops.
 */
export function watchRewards(): () => void {
	let stopped = false;
	const stops: (() => void)[] = [];
	const refresh = () => refreshWallet().catch(console.error);

	// Until the wallet loads, assume the equipped things are owned, so the app
	// doesn't flash the defaults at launch.
	stops.push(
		$effect.root(() => {
			$effect(() => {
				const check = rewards.wallet !== null;
				showTheme(equipped("theme", settings.theme, check));
				const app = document.getElementById("app");
				if (app) showBackground(app, equipped("background", settings.background, check));
			});
		}),
	);

	refresh();
	loadShop(); // new or changed themes and backgrounds
	for (const unlisten of [
		// Pomodoros finished here, and from other devices.
		listen("pomodoro-completed", refresh),
		listen("history-changed", refresh),
		// Purchases synced from the account.
		listen<Wallet>("wallet-changed", (event) => (rewards.wallet = event.payload)),
	]) {
		unlisten.then((stop) => (stopped ? stop() : stops.push(stop)), console.error);
	}

	return () => {
		stopped = true;
		stops.forEach((stop) => stop());
	};
}
