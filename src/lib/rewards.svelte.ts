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
 * both out from the pomodoro history; this file holds the shop's catalog.
 * Prices are only on the server (shop_prices), so they can change without an
 * app update; without a connection the shop is closed.
 */

export type ItemKind = "theme" | "background" | "sound";

export interface ShopItem {
	id: string;
	kind: ItemKind;
	name: string;
	/** The default of its kind: always owned, with or without the shop. */
	free?: boolean;
	/** What equipping sets: a theme or background name, or a sound name. */
	value: string;
}

const theme = (value: string, name: string, free = false): ShopItem => ({
	id: `theme:${value}`,
	kind: "theme",
	name,
	free,
	value,
});
const background = (value: string, name: string, free = false): ShopItem => ({
	id: `background:${value}`,
	kind: "background",
	name,
	free,
	value,
});
const sound = (file: string, name: string, free = false): ShopItem => ({
	id: `sound:${file}`,
	kind: "sound",
	name,
	free,
	value: `Pomodorable ${name}`,
});

export const catalog: ShopItem[] = [
	theme("indigo", "Indigo", true),
	theme("rose", "Rose"),
	theme("emerald", "Emerald"),
	theme("amber", "Amber"),
	theme("sky", "Sky"),
	theme("fuchsia", "Fuchsia"),
	theme("teal", "Teal"),
	theme("slate", "Slate"),
	background("photo", "Mountains", true),
	background("dusk", "Dusk"),
	background("aurora", "Aurora"),
	background("ocean", "Ocean"),
	background("forest", "Forest"),
	background("sakura", "Sakura"),
	background("midnight", "Midnight"),
	sound("marimba", "Marimba", true),
	sound("kalimba", "Kalimba"),
	sound("woodblock", "Woodblock"),
	sound("chime", "Chime"),
	sound("bowl", "Bowl"),
];

/** The shop item for a sound name, if it's one of the app's own. */
export const soundItem = (name: string) => catalog.find((i) => i.kind === "sound" && i.value === name);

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

/**
 * What each item costs this account now, as the server works it out (each
 * paid item bought raises the rest). Null until loaded, or if it couldn't be.
 */
export const shop: { prices: Record<string, number> | null; unavailable: boolean } = $state({
	prices: null,
	unavailable: false,
});

/** Asks the server what things cost. */
export async function loadPrices() {
	try {
		const { data, error } = await supabase.rpc("shop_prices");
		if (error) throw error;
		shop.prices = Object.fromEntries(data.map((row) => [row.item_id, row.price]));
		shop.unavailable = false;
	} catch (e) {
		console.error(e);
		shop.prices = null;
		shop.unavailable = true;
	}
}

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
	await Promise.all([refreshWallet(), loadPrices()]);
}

/** The equipped item of a kind, falling back to the free one if it isn't owned. */
const equipped = (kind: ItemKind, value: string) => {
	const item = catalog.find((i) => i.kind === kind && i.value === value);
	return item && owns(item) ? value : catalog.find((i) => i.kind === kind && i.free)!.value;
};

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
				document.documentElement.dataset.theme = check ? equipped("theme", settings.theme) : settings.theme;
				const app = document.getElementById("app");
				if (app) app.dataset.bg = check ? equipped("background", settings.background) : settings.background;
			});
		}),
	);

	refresh();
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
