<script lang="ts">
	import { rewards } from "./rewards.svelte";
	import MaterialSymbolsPaidOutlineRounded from "~icons/material-symbols/paid-outline-rounded";

	const wallet = $derived(rewards.wallet);
	/** How far through the current level, 0–1. */
	const progress = $derived(
		wallet ? (wallet.xp - wallet.levelStartXp) / (wallet.nextLevelXp - wallet.levelStartXp) : 0,
	);
</script>

<div
	class="flex items-center gap-2 text-xs text-white/80 tabular-nums"
	title={wallet ? `${wallet.xp - wallet.levelStartXp} / ${wallet.nextLevelXp - wallet.levelStartXp} XP to level ${wallet.level + 1}` : undefined}
>
	<span class="font-semibold text-white">Level {wallet?.level ?? 1}</span>
	<div
		class="h-1.5 flex-1 overflow-hidden rounded-full bg-black/25"
		role="progressbar"
		aria-label="XP toward the next level"
		aria-valuemin={0}
		aria-valuemax={100}
		aria-valuenow={Math.round(progress * 100)}
	>
		<div class="h-full rounded-full bg-white/80 transition-[width] duration-700" style="width: {progress * 100}%"></div>
	</div>
	<span class="flex items-center gap-0.5">
		{wallet?.coins ?? 0}
		<MaterialSymbolsPaidOutlineRounded class="text-sm" role="img" aria-label="coins" />
	</span>
</div>
