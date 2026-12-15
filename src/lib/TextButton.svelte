<script lang="ts">
	import type { HTMLButtonAttributes } from "svelte/elements";

	let { class: className = "", children, ...rest }: HTMLButtonAttributes = $props();
</script>

<button {...rest} class="{className} rounded-sm px-2 transition-all duration-200">
	{@render children?.()}
</button>
