<script lang="ts">
	import { Dialog } from "bits-ui";
	import MaterialSymbolsClose from "~icons/material-symbols/close";
	import GoogleCalendarSettings from "./GoogleCalendarSettings.svelte";
	import DiscordSettings from "./DiscordSettings.svelte";
	import TimerSettings from "./TimerSettings.svelte";

	let { open = $bindable(false) }: { open?: boolean } = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Portal>
		<Dialog.Overlay class="fixed inset-0 z-40 bg-black/30" />
		<Dialog.Content
			class="fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-[min(32rem,calc(100vw-2rem))] max-h-[calc(100vh-2rem)] overflow-y-auto p-6 space-y-6 text-left text-white glass-morphism bg-indigo-400/40 border-indigo-100/30 backdrop-blur-md"
		>
			<div class="flex items-center justify-between">
				<Dialog.Title class="text-xl">Settings</Dialog.Title>
				<Dialog.Close class="rounded-sm px-2" aria-label="Close settings">
					<MaterialSymbolsClose class="text-lg opacity-60 hover:opacity-100 transition-all" />
				</Dialog.Close>
			</div>
			<TimerSettings />
			<hr class="border-white/20" />
			<GoogleCalendarSettings />
			<hr class="border-white/20" />
			<DiscordSettings />
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
