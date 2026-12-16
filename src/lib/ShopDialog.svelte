<script lang="ts">
	import { invoke } from "@tauri-apps/api/core";
	import { Dialog } from "bits-ui";
	import MaterialSymbolsClose from "~icons/material-symbols/close";
	import MaterialSymbolsLockOutline from "~icons/material-symbols/lock-outline";
	import MaterialSymbolsCheckRounded from "~icons/material-symbols/check-rounded";
	import MaterialSymbolsVolumeUpOutline from "~icons/material-symbols/volume-up-outline";
	import { settings } from "./appSettings.svelte";
	import { buy, catalog, loadShop, refreshWallet, owns, rewards, shop, type ItemKind, type ShopItem } from "./rewards.svelte";
	import XpBar from "./XpBar.svelte";
	import MaterialSymbolsPaidOutlineRounded from "~icons/material-symbols/paid-outline-rounded";
	import { account } from "./sync/account.svelte";

	let { open = $bindable(false) }: { open?: boolean } = $props();

	const sections: { kind: ItemKind; title: string; hint: string }[] = [
		{ kind: "theme", title: "Themes", hint: "The color of panels, buttons and highlights." },
		{ kind: "background", title: "Backgrounds", hint: "Behind everything." },
		{ kind: "sound", title: "Sounds", hint: "Plays when a pomodoro or break ends." },
	];

	const settingFor = { theme: "theme", background: "background", sound: "sound" } as const;
	const isEquipped = (item: ShopItem) => settings[settingFor[item.kind]] === item.value;
	const equip = (item: ShopItem) => (settings[settingFor[item.kind]] = item.value);

	let error = $state<string | null>(null);
	let buying = $state<string | null>(null);

	async function purchase(item: ShopItem) {
		error = null;
		buying = item.id;
		try {
			await buy(item);
			equip(item);
		} catch (e) {
			error = String(e);
		} finally {
			buying = null;
		}
	}

	const preview = (item: ShopItem) =>
		invoke("preview_notification_sound", { sound: item.value, volume: settings.soundVolume }).catch(console.error);

	const coins = $derived(rewards.wallet?.coins ?? 0);

	// Each time it opens: start fresh, and pick up XP or purchases from elsewhere.
	$effect(() => {
		if (!open) return;
		error = null;
		refreshWallet().catch(console.error);
	});

	// What's for sale and what it costs, each time it opens or the account changes.
	$effect(() => {
		if (!open) return;
		void account.user?.id;
		loadShop();
	});
</script>

<Dialog.Root bind:open>
	<Dialog.Portal>
		<Dialog.Overlay class="fixed inset-0 z-40 bg-black/30" />
		<Dialog.Content
			class="fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-[min(36rem,calc(100vw-2rem))] max-h-[calc(100vh-4rem)] overflow-y-auto p-6 space-y-6 text-left text-white glass-morphism bg-accent-400/40 border-accent-100/30 backdrop-blur-md"
		>
			<div class="flex items-center justify-between">
				<Dialog.Title class="text-xl">Shop</Dialog.Title>
				<Dialog.Close class="rounded-sm px-2" aria-label="Close shop">
					<MaterialSymbolsClose class="text-lg opacity-60 hover:opacity-100 transition-all" />
				</Dialog.Close>
			</div>

			<div class="space-y-1">
				<XpBar />
				<p class="text-sm text-white/70">
					Finish pomodoros to earn XP: one per focused minute, overtime included. Every XP is also a coin
					to spend here; spending never lowers your level.
				</p>
			</div>

			{#if account.user === null}
				<p class="rounded-xs bg-black/20 px-3 py-2 text-sm">
					Sign in (Settings → Account) to buy things: what you own stays with your account, on all
					your devices. You earn XP either way.
				</p>
			{/if}

			{#if shop.unavailable}
				<p class="rounded-xs bg-black/20 px-3 py-2 text-sm">
					The shop needs an internet connection. What you own can still be used.
				</p>
			{/if}

			{#if error}
				<p role="alert" class="rounded-xs bg-red-500/30 px-3 py-2 text-sm">{error}</p>
			{/if}

			{#each sections as section (section.kind)}
				<section class="space-y-2">
					<div>
						<h3 class="font-semibold">{section.title}</h3>
						<p class="text-sm text-white/70">{section.hint}</p>
					</div>
					<div class="grid grid-cols-2 sm:grid-cols-3 gap-2">
						{#each catalog().filter((i) => i.kind === section.kind) as item (item.id)}
							{@const owned = owns(item)}
							{@const equipped = owned && isEquipped(item)}
							{@const price = shop.prices?.[item.id]}
							<div
								class="flex flex-col gap-2 rounded-sm border p-2 transition-all {equipped
									? 'border-white/70 bg-white/15'
									: 'border-white/15 bg-black/15'}"
							>
								{#if item.kind === "theme"}
									<div class="flex h-12 overflow-hidden rounded-xs">
										{#each [200, 300, 400, 600, 900] as shade (shade)}
											<div class="flex-1" style:background={item.look?.colors?.[shade]}></div>
										{/each}
									</div>
								{:else if item.kind === "background"}
									<div
										class="bg-swatch h-12 rounded-xs bg-cover bg-center"
										data-bg={item.look ? undefined : item.value}
										style:background-image={item.look?.image}
										style:background-size={item.look?.size}
									></div>
								{:else}
									<button
										onclick={() => preview(item)}
										class="flex h-12 items-center justify-center gap-1 rounded-xs bg-black/20 text-sm hover:bg-black/30 transition-all"
										aria-label="Preview {item.name}"
									>
										<MaterialSymbolsVolumeUpOutline class="text-base" /> Preview
									</button>
								{/if}
								<div class="flex items-center justify-between gap-1 text-sm">
									<span class="truncate">{item.name}</span>
									{#if equipped}
										<span class="flex items-center gap-0.5 text-xs text-white/80"><MaterialSymbolsCheckRounded /> In use</span>
									{:else if owned}
										<button onclick={() => equip(item)} class="rounded-xs bg-white/20 px-2 py-0.5 text-xs hover:bg-white/30 transition-all">Use</button>
									{:else if price === undefined}
										<span class="text-xs text-white/60">{shop.unavailable ? "Offline" : shop.prices ? "Not for sale" : "…"}</span>
									{:else}
										<button
											onclick={() => purchase(item)}
											disabled={!account.user || coins < price || buying !== null}
											title={!account.user
												? "Sign in to buy"
												: coins < price
													? `${price - coins} more coins needed`
													: `Buy for ${price} coins`}
											class="flex items-center gap-0.5 rounded-xs bg-white/90 px-2 py-0.5 text-xs font-semibold text-accent-900 hover:bg-white disabled:bg-white/20 disabled:text-white/70 disabled:font-normal transition-all"
										>
											{#if !account.user || coins < price}<MaterialSymbolsLockOutline />{/if}
											{price}
											<MaterialSymbolsPaidOutlineRounded class="text-sm" aria-hidden="true" />
										</button>
									{/if}
								</div>
							</div>
						{/each}
					</div>
				</section>
			{/each}
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
