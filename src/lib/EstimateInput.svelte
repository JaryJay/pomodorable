<script lang="ts">
	/** Optional pomodoro estimate: `null` means no estimate. */
	let {
		value = $bindable(null),
		onkeydown,
	}: {
		value?: number | null;
		onkeydown?: (event: KeyboardEvent) => void;
	} = $props();

	function onInput(event: Event & { currentTarget: HTMLInputElement }) {
		const n = Math.floor(Number(event.currentTarget.value));
		value = event.currentTarget.value !== "" && n > 0 ? n : null;
	}

	const increment = () => (value = (value ?? 0) + 1);
	const decrement = () => (value = value && value > 1 ? value - 1 : null);
</script>

<div>Est Pomodoros <span class="text-white/50">(optional)</span></div>
<div class="flex max-h-12 space-x-2">
	<input
		value={value ?? ""}
		oninput={onInput}
		{onkeydown}
		type="number"
		min="1"
		placeholder="—"
		class="p-4 w-24 bg-indigo-200/10 border-none active:border-none placeholder:text-white/40 glass-morphism-basic"
	/>
	<button onclick={increment} tabindex="-1">+</button>
	<button onclick={decrement} tabindex="-1">-</button>
</div>
