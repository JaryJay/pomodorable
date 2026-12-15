<script lang="ts">
	import type { HTMLButtonAttributes } from "svelte/elements";

	let { class: className = "", children, ...rest }: HTMLButtonAttributes = $props();
</script>

<button {...rest} class="{className} hover:border-[#646cff]/20 border-2 rounded-xs py-2 px-8 transition-all duration-200 glass-morphism">
	{@render children?.()}
</button>
