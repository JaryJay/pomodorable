<script lang="ts">
	import { Label, ToggleGroup } from "bits-ui";
	import MaterialSymbolsTimer from "~icons/material-symbols/timer";
	import DurationInput from "./DurationInput.svelte";
	import SoundSelect from "./SoundSelect.svelte";
	import VolumeSlider from "./VolumeSlider.svelte";
	import Toggle from "./Toggle.svelte";
	import { settings, type AutoStart } from "./appSettings.svelte";
	import { isWindows, trayName } from "./platform";

	/** As in timer.rs: with the longest pomodoro, still within a day. */
	const MAX_OVERTIME_MINUTES = 20 * 60;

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
		<SoundSelect bind:value={settings.sound} volume={settings.soundVolume} />
	</div>

	<!-- Windows' sound player has no volume control. -->
	{#if !isWindows}
		<div class="flex items-center justify-between space-x-4">
			<div>
				<Label.Root for="sound-volume">Volume</Label.Root>
				<p class="text-sm text-white/70">Above 100% plays louder than normal.</p>
			</div>
			<VolumeSlider id="sound-volume" bind:value={settings.soundVolume} sound={settings.sound} />
		</div>
	{/if}

	<div class="flex items-center justify-between space-x-4">
		<div>
			<Label.Root for="allow-overtime">Keep going past the end</Label.Root>
			<p class="text-sm text-white/70">
				When a pomodoro's time is up, the timer counts up until you take a break. Overtime
				counts toward your stats.
			</p>
		</div>
		<Toggle id="allow-overtime" bind:checked={settings.allowOvertime} />
	</div>

	{#if settings.allowOvertime}
		<div class="flex items-center justify-between space-x-4">
			<div>
				<Label.Root for="max-overtime">Longest overtime</Label.Root>
				<p class="text-sm text-white/70">
					Then the pomodoro ends with the alarm, and the break starts if auto-start is on for breaks.
					{#if settings.maxOvertimeMinutes === null}Twice your pomodoro unless you change it.{:else}
						<button class="underline hover:text-white" onclick={() => (settings.maxOvertimeMinutes = null)}
							>Make it twice your pomodoro</button
						>{/if}
				</p>
			</div>
			<DurationInput
				id="max-overtime"
				bind:value={() => settings.maxOvertimeMinutes ?? settings.pomodoroMinutes * 2, (v) => (settings.maxOvertimeMinutes = v)}
				max={MAX_OVERTIME_MINUTES}
			/>
		</div>
	{/if}

	<div class="flex items-center justify-between space-x-4">
		<div>
			<Label.Root for="start-on-launch">Start timer on launch</Label.Root>
			<p class="text-sm text-white/70">Otherwise it waits for you to press Start.</p>
		</div>
		<Toggle id="start-on-launch" bind:checked={settings.startOnLaunch} />
	</div>

	<!-- Windows can't show text beside a tray icon, so there's no countdown there. -->
	{#if !isWindows}
		<div class="flex items-center justify-between space-x-4">
			<div>
				<Label.Root for="show-in-menu-bar">Show countdown in {trayName}</Label.Root>
				<p class="text-sm text-white/70">Time left appears next to the {trayName} icon.</p>
			</div>
			<Toggle id="show-in-menu-bar" bind:checked={settings.showInMenuBar} />
		</div>
	{/if}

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
					class="flex-1 rounded-xs py-1 text-sm transition-all data-[state=on]:bg-accent-300/40 data-[state=on]:font-semibold data-[state=off]:text-white/70 data-[state=off]:hover:text-white"
				>
					{option.label}
				</ToggleGroup.Item>
			{/each}
		</ToggleGroup.Root>
	</div>
</section>
