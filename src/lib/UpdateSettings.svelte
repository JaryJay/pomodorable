<script lang="ts">
	import { invoke } from "@tauri-apps/api/core";
	import { onMount } from "svelte";
	import MaterialSymbolsDownloadRounded from "~icons/material-symbols/download-rounded";

	interface UpdateInfo {
		current: string;
		latest: string | null;
		url: string | null;
	}

	let info: UpdateInfo | null = $state(null);
	let checking = $state(false);
	let failed = $state(false);

	/** Asks GitHub for a newer release (cached for an hour unless `force`). */
	async function check(force: boolean) {
		checking = true;
		failed = false;
		try {
			info = await invoke<UpdateInfo>("check_for_update", { force });
		} catch (error) {
			console.error(error);
			failed = true;
		} finally {
			checking = false;
		}
	}

	// Checks each time Settings opens (this component is only mounted then).
	onMount(() => {
		check(false);
	});

	const openUpdate = () => invoke("open_update").catch(console.error);
</script>

<section class="flex items-center justify-between gap-4 text-sm">
	{#if info?.latest}
		<p>
			<span class="font-semibold">Pomodorable {info.latest} is available.</span>
			<span class="text-white/70">You have {info.current}.</span>
		</p>
		<button
			onclick={openUpdate}
			class="flex shrink-0 items-center gap-1 rounded-md bg-white/90 px-3 py-1.5 font-semibold text-indigo-900 hover:bg-white transition-all"
		>
			<MaterialSymbolsDownloadRounded class="text-base" aria-hidden="true" />
			Get {info.latest}
		</button>
	{:else}
		<p class="text-white/70">
			{#if checking}
				Checking for updates…
			{:else if failed}
				Couldn't check for updates.
			{:else if info}
				Pomodorable {info.current} is the latest version.
			{/if}
		</p>
		<button
			onclick={() => check(true)}
			disabled={checking}
			class="shrink-0 text-white/80 hover:text-white hover:underline underline-offset-2 disabled:opacity-50 disabled:no-underline"
		>
			Check again
		</button>
	{/if}
</section>
