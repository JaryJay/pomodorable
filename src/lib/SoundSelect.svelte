<script lang="ts">
	import { invoke } from "@tauri-apps/api/core";
	import { Button, Select } from "bits-ui";
	import MaterialSymbolsExpandMoreRounded from "~icons/material-symbols/expand-more-rounded";
	import MaterialSymbolsCheckRounded from "~icons/material-symbols/check-rounded";
	import MaterialSymbolsVolumeUpOutline from "~icons/material-symbols/volume-up-outline";
	import { rewards, soundAvailable } from "./rewards.svelte";

	let { value = $bindable("Pomodorable Marimba"), volume = 1 }: { value?: string; volume?: number } = $props();

	/** The system sounds this platform offers, from the backend. */
	let systemSounds = $state<string[]>([]);
	invoke<{ sounds: string[]; default: string }>("list_notification_sounds")
		.then((list) => {
			systemSounds = list.sounds;
			// A sound saved on another platform (or the old macOS default) may not exist here.
			if (value !== "none" && !list.sounds.includes(value)) value = list.default;
		})
		.catch(console.error);
	// The app's own sounds show once bought in the shop (all of them until the wallet loads).
	const items = $derived([
		{ value: "none", label: "None" },
		...systemSounds.filter((s) => !rewards.wallet || soundAvailable(s) || s === value).map((s) => ({ value: s, label: s })),
	]);
	const label = $derived(items.find((i) => i.value === value)?.label ?? value);

	const preview = () =>
		invoke("preview_notification_sound", { sound: value, volume }).catch(console.error);
</script>

<div class="flex items-center gap-2 shrink-0">
	<Select.Root type="single" bind:value={() => value, (v) => v && (value = v)} {items}>
		<Select.Trigger
			aria-label="Notification sound"
			class="flex h-8 w-48 items-center justify-between rounded-xs bg-black/20 px-3 text-sm outline-hidden focus-visible:ring-2 focus-visible:ring-white/50"
		>
			<span class="truncate">{label}</span>
			<MaterialSymbolsExpandMoreRounded class="text-base text-white/60" />
		</Select.Trigger>
		<Select.Portal>
			<Select.Content
				sideOffset={4}
				class="z-[60] max-h-64 w-(--bits-select-anchor-width) overflow-y-auto rounded-sm border border-white/20 bg-accent-950/90 p-1 text-sm text-white shadow-lg backdrop-blur-md outline-hidden"
			>
				<Select.Viewport>
					{#each items as item (item.value)}
						<Select.Item
							value={item.value}
							label={item.label}
							class="flex cursor-pointer items-center justify-between rounded-xs px-2 py-1 outline-hidden data-highlighted:bg-white/15"
						>
							{#snippet children({ selected })}
								{item.label}
								{#if selected}<MaterialSymbolsCheckRounded class="text-base" />{/if}
							{/snippet}
						</Select.Item>
					{/each}
				</Select.Viewport>
			</Select.Content>
		</Select.Portal>
	</Select.Root>
	<Button.Root
		onclick={preview}
		disabled={value === "none"}
		title="Preview sound"
		aria-label="Preview sound"
		class="flex size-8 items-center justify-center rounded-xs bg-black/20 hover:bg-black/30 disabled:opacity-40 transition-all"
	>
		<MaterialSymbolsVolumeUpOutline class="text-base" />
	</Button.Root>
</div>
