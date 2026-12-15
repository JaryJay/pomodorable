<script lang="ts">
	import { Switch } from "bits-ui";

	let { id, checked = $bindable(false) }: { id: string; checked?: boolean } = $props();
</script>

<Switch.Root
	{id}
	bind:checked
	class="inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-white/20 px-0.5 transition-colors data-[state=checked]:bg-indigo-500 data-[state=unchecked]:bg-black/25 focus-visible:outline-2 focus-visible:outline-white/60"
>
	<Switch.Thumb
		class="pointer-events-none block size-5 rounded-full bg-white shadow-sm transition-transform data-[state=checked]:translate-x-5 data-[state=unchecked]:translate-x-0"
	/>
</Switch.Root>
