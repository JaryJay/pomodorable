<script lang="ts">
	import { invoke } from "@tauri-apps/api/core";
	import { Slider } from "bits-ui";

	let {
		id,
		value = $bindable(1),
		sound,
	}: {
		id?: string;
		/** 1 is the sound's normal volume, up to 3. */
		value?: number;
		/** Played at the new volume when the slider is let go. */
		sound: string;
	} = $props();

	const percent = $derived(Math.round(value * 100));

	function preview(volume: number) {
		if (sound === "none") return;
		invoke("preview_notification_sound", { sound, volume }).catch(console.error);
	}
</script>

<div class="flex items-center gap-3">
	<Slider.Root
		type="single"
		bind:value={() => percent, (v) => (value = v / 100)}
		onValueCommit={(v) => preview(v / 100)}
		min={25}
		max={300}
		step={25}
		disabled={sound === "none"}
		class="relative flex h-5 w-36 touch-none select-none items-center data-disabled:opacity-40"
	>
		<span class="relative h-1.5 w-full grow overflow-hidden rounded-full bg-black/25">
			<Slider.Range class="absolute h-full bg-white/80" />
		</span>
		<Slider.Thumb
			index={0}
			{id}
			aria-label="Notification volume"
			aria-valuetext="{percent}%"
			class="block size-4 rounded-full bg-white shadow-md outline-hidden focus-visible:ring-2 focus-visible:ring-white/60 data-active:scale-110 transition-transform"
		/>
	</Slider.Root>
	<span class="w-11 text-right text-sm tabular-nums text-white/80">{percent}%</span>
</div>
