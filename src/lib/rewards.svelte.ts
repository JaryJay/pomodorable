import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { settings } from "./appSettings.svelte";
import { account } from "./sync/account.svelte";
import { buyForAccount } from "./sync/engine.svelte";

/**
 * Rewards: XP comes only from finished pomodoros (1 per focused minute, overtime
 * included, up to 180 per pomodoro; completing tasks earns nothing). Coins are
 * XP minus what's been spent. The Rust side (src-tauri/src/rewards.rs) works
 * both out from the pomodoro history; this file holds the shop's catalog.
 */

export type ItemKind = "theme" | "background" | "sound";

export interface ShopItem {
	id: string;
	kind: ItemKind;
	name: string;
	/** What it costs before anything's been bought (see priceOf); 0 for the free defaults. */
	price: number;
	/** What equipping sets: a theme or background name, or a sound name. */
	value: string;
}

const THEME_PRICE = 150;
const BACKGROUND_PRICE = 250;
const SOUND_PRICE = 200;

const theme = (value: string, name: string, price = THEME_PRICE): ShopItem => ({
	id: `theme:${value}`,
	kind: "theme",
	name,
	price,
	value,
});
const background = (value: string, name: string, price = BACKGROUND_PRICE): ShopItem => ({
	id: `background:${value}`,
	kind: "background",
	name,
	price,
	value,
});
const sound = (file: string, name: string, price = SOUND_PRICE): ShopItem => ({
	id: `sound:${file}`,
	kind: "sound",
	name,
	price,
	value: `Pomodorable ${name}`,
});

export const catalog: ShopItem[] = [
	theme("indigo", "Indigo", 0),
	theme("rose", "Rose"),
	theme("emerald", "Emerald"),
	theme("amber", "Amber"),
	theme("sky", "Sky"),
	theme("fuchsia", "Fuchsia"),
	theme("teal", "Teal"),
	theme("slate", "Slate"),
	background("photo", "Mountains", 0),
	background("dusk", "Dusk"),
	background("aurora", "Aurora"),
	background("ocean", "Ocean"),
	background("forest", "Forest"),
	background("sakura", "Sakura"),
	background("midnight", "Midnight"),
	sound("marimba", "Marimba", 0),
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

export const owns = (item: ShopItem) => item.price === 0 || !!rewards.wallet?.owned.includes(item.id);

/**
 * Each paid item bought makes every other one cost this much more, so the
 * whole shop takes months to unlock, not days. The server (buy_item) charges
 * the same.
 */
export const PRICE_GROWTH = 1.2;

/** What an item costs after `bought` paid items, to the nearest 10 coins. */
export const priceAfter = (base: number, bought: number) =>
	base === 0 ? 0 : Math.round((base * PRICE_GROWTH ** bought) / 10) * 10;

/** How many paid items are owned. */
const paidOwned = () =>
	(rewards.wallet?.owned ?? []).filter((id) => (catalog.find((i) => i.id === id)?.price ?? 0) > 0).length;

/** What an item costs now. */
export const priceOf = (item: ShopItem) => priceAfter(item.price, paidOwned());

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
	await refreshWallet();
}

/** The equipped item of a kind, falling back to the free one if it isn't owned. */
const equipped = (kind: ItemKind, value: string) => {
	const item = catalog.find((i) => i.kind === kind && i.value === value);
	return item && owns(item) ? value : catalog.find((i) => i.kind === kind && i.price === 0)!.value;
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
