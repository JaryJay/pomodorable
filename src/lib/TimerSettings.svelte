<script lang="ts">
	import { Label, Switch, ToggleGroup } from "bits-ui";
	import MaterialSymbolsTimer from "~icons/material-symbols/timer";
	import DurationInput from "./DurationInput.svelte";
	import SoundSelect from "./SoundSelect.svelte";
	import { settings, type AutoStart } from "./appSettings.svelte";

	const autoStartOptions: { value: AutoStart; label: string }[] = [
		{ value: "always", label: "Always" },
		{ value: "breaks", label: "Breaks only" },
		{ value: "never", label: "Never" },
	];
</script>

<section class="space-y-4">
	<div class="flex items-start space-x-3">
		<MaterialSymbolsTimer class="text-2xl shrink-0 mt-0.5" />
		<h3 class="font-semibold">Timer</h3>
	</div>

	<div class="space-y-2">
		<div class="flex items-center justify-between space-x-4">
			<Label.Root for="pomodoro-minutes">Pomodoro</Label.Root>
			<DurationInput id="pomodoro-minutes" bind:value={settings.pomodoroMinutes} />
		</div>
		<div class="flex items-center justify-between space-x-4">
			<Label.Root for="short-break-minutes">Short break</Label.Root>
			<DurationInput id="short-break-minutes" bind:value={settings.shortBreakMinutes} />
		</div>
		<div class="flex items-center justify-between space-x-4">
			<Label.Root for="long-break-minutes">Long break</Label.Root>
			<DurationInput id="long-break-minutes" bind:value={settings.longBreakMinutes} />
		</div>
		<div class="flex items-center justify-between space-x-4">
			<Label.Root for="long-break-interval">Long break every</Label.Root>
			<DurationInput
				id="long-break-interval"
				bind:value={settings.longBreakInterval}
				min={1}
				max={12}
				unit="pomodoros"
				integer
			/>
		</div>
	</div>

	<div class="flex items-center justify-between space-x-4">
		<div>
			<div>Notification sound</div>
			<p class="text-sm text-white/70">Plays when a pomodoro or break ends.</p>
		</div>
		<SoundSelect bind:value={settings.sound} />
	</div>

	<div class="flex items-center justify-between space-x-4">
		<div>
			<Label.Root for="start-on-launch">Start timer on launch</Label.Root>
			<p class="text-sm text-white/70">Otherwise it waits for you to press Start.</p>
		</div>
		<Switch.Root
			id="start-on-launch"
			bind:checked={settings.startOnLaunch}
			class="inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-white/20 px-0.5 transition-colors data-[state=checked]:bg-indigo-500 data-[state=unchecked]:bg-black/25 focus-visible:outline-2 focus-visible:outline-white/60"
		>
			<Switch.Thumb
				class="pointer-events-none block size-5 rounded-full bg-white shadow-sm transition-transform data-[state=checked]:translate-x-5 data-[state=unchecked]:translate-x-0"
			/>
		</Switch.Root>
	</div>

	<div class="space-y-2">
		<div>
			<div>Auto-start next phase</div>
			<p class="text-sm text-white/70">
				When a pomodoro or break ends, whether the next one starts by itself.
			</p>
		</div>
		<ToggleGroup.Root
			type="single"
			aria-label="Auto-start next phase"
			bind:value={
				() => settings.autoStartNext,
				// Ignore deselecting: one option is always chosen.
				(v) => v && (settings.autoStartNext = v as AutoStart)
			}
			class="flex rounded-sm bg-black/20 p-1"
		>
			{#each autoStartOptions as option (option.value)}
				<ToggleGroup.Item
					value={option.value}
					class="flex-1 rounded-xs py-1 text-sm transition-all data-[state=on]:bg-indigo-300/40 data-[state=on]:font-semibold data-[state=off]:text-white/70 data-[state=off]:hover:text-white"
				>
					{option.label}
				</ToggleGroup.Item>
			{/each}
		</ToggleGroup.Root>
	</div>
</section>
