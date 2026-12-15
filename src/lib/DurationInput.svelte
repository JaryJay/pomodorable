<script lang="ts">
	import { Button } from "bits-ui";

	let {
		id,
		value = $bindable(),
		min = 1,
		max = 180,
	}: { id: string; value: number; min?: number; max?: number } = $props();

	const clamp = (n: number) => Math.min(max, Math.max(min, n));

	function onChange(event: Event & { currentTarget: HTMLInputElement }) {
		const n = Number(event.currentTarget.value);
		if (Number.isFinite(n) && n > 0) value = clamp(n);
		event.currentTarget.value = String(value);
	}

	const stepClass =
		"size-8 rounded-xs bg-black/20 hover:bg-black/30 disabled:opacity-40 transition-all";
</script>

<div class="flex items-center space-x-1 shrink-0">
	<Button.Root class={stepClass} aria-label="Decrease" disabled={value <= min} onclick={() => (value = clamp(value - 1))}>−</Button.Root>
	<input
		{id}
		type="number"
		inputmode="decimal"
		{min}
		{max}
		step="0.5"
		value={value}
		onchange={onChange}
		class="w-14 h-8 rounded-xs bg-black/20 text-center outline-hidden focus-visible:ring-2 focus-visible:ring-white/50 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
	/>
	<Button.Root class={stepClass} aria-label="Increase" disabled={value >= max} onclick={() => (value = clamp(value + 1))}>+</Button.Root>
	<span class="pl-1 text-sm text-white/70">min</span>
</div>
