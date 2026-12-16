<script lang="ts">
	import { Dialog } from "bits-ui";
	import MaterialSymbolsClose from "~icons/material-symbols/close";
	import GoogleCalendarSettings from "./GoogleCalendarSettings.svelte";
	import DiscordSettings from "./DiscordSettings.svelte";
	import AccountSettings from "./AccountSettings.svelte";
	import TimerSettings from "./TimerSettings.svelte";
	import UpdateSettings from "./UpdateSettings.svelte";

	let {
		open = $bindable(false),
		onshowshortcuts,
	}: { open?: boolean; onshowshortcuts?: () => void } = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Portal>
		<Dialog.Overlay class="fixed inset-0 z-40 bg-black/30" />
		<Dialog.Content
			class="fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-[min(32rem,calc(100vw-2rem))] max-h-[calc(100vh-2rem)] overflow-y-auto p-6 space-y-6 text-left text-white glass-morphism bg-accent-400/40 border-accent-100/30 backdrop-blur-md"
		>
			<div class="flex items-center justify-between">
				<Dialog.Title class="text-xl">Settings</Dialog.Title>
				<Dialog.Close class="rounded-sm px-2" aria-label="Close settings">
					<MaterialSymbolsClose class="text-lg opacity-60 hover:opacity-100 transition-all" />
				</Dialog.Close>
			</div>
			<AccountSettings />
			<hr class="border-white/20" />
			<TimerSettings />
			<hr class="border-white/20" />
			<GoogleCalendarSettings />
			<hr class="border-white/20" />
			<DiscordSettings />
			<hr class="border-white/20" />
			<UpdateSettings />
			<hr class="border-white/20" />
			<button onclick={onshowshortcuts} class="text-sm text-white/80 hover:text-white hover:underline underline-offset-2">
				Keyboard shortcuts <kbd class="ml-1 rounded-xs border border-white/25 bg-black/25 px-1.5 py-0.5 font-sans text-xs">?</kbd>
			</button>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
