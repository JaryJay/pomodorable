<script lang="ts">
	import { Label } from "bits-ui";
	import MaterialSymbolsSportsEsportsOutline from "~icons/material-symbols/sports-esports-outline";
	import Toggle from "./Toggle.svelte";
	import { settings } from "./appSettings.svelte";
</script>

<section class="flex items-start justify-between space-x-4">
	<div class="flex items-start space-x-3">
		<MaterialSymbolsSportsEsportsOutline class="text-2xl shrink-0 mt-0.5" />
		<div>
			<Label.Root for="discord-presence" class="font-semibold">Discord status</Label.Root>
			<p class="text-sm text-white/70">
				While a pomodoro runs, show “Focusing on <i>task</i>” with a countdown on your
				Discord profile. Task names are visible to anyone who can see your profile.
			</p>
		</div>
	</div>
	<Toggle id="discord-presence" bind:checked={settings.discordPresence} />
</section>
