<script lang="ts">
	import { invoke } from "@tauri-apps/api/core";
	import { onMount } from "svelte";
	import MaterialSymbolsCalendarMonth from "~icons/material-symbols/calendar-month";
	import Button from "./Button.svelte";
	import { trayName } from "./platform";

	interface GoogleStatus {
		configured: boolean;
		connected: boolean;
		clientFilePath: string;
	}

	let status: GoogleStatus | null = $state(null);
	let busy = $state(false);
	let message = $state("");

	async function refresh() {
		try {
			status = await invoke<GoogleStatus>("google_status");
		} catch (error) {
			message = String(error);
		}
	}

	async function onClick() {
		if (!status || busy) return;
		message = "";
		busy = true;
		try {
			if (status.connected) {
				await invoke("google_disconnect");
			} else {
				message = "Finish signing in in your browser…";
				await invoke("google_connect");
				message = "";
			}
		} catch (error) {
			message = String(error);
		} finally {
			busy = false;
			await refresh();
		}
	}

	onMount(refresh);
</script>

<section class="space-y-3">
	<div class="flex items-start justify-between space-x-4">
		<div class="flex items-start space-x-3">
			<MaterialSymbolsCalendarMonth class="text-2xl shrink-0 mt-0.5" />
			<div>
				<h3 class="font-semibold">Google Calendar</h3>
				<p class="text-sm text-white/70">
					5 minutes before a calendar event starts, add it as a task
					and send a notification.
				</p>
			</div>
		</div>
		{#if status?.configured}
			<Button onclick={onClick} disabled={busy} class="shrink-0 whitespace-nowrap disabled:opacity-50">
				{#if busy}
					{status.connected ? "Disconnecting…" : "Connecting…"}
				{:else}
					{status.connected ? "Disconnect" : "Connect"}
				{/if}
			</Button>
		{/if}
	</div>

	{#if status && !status.configured}
		<p class="text-sm text-white/70">
			To connect, save your Google Cloud "Desktop app" OAuth client JSON
			as <code class="text-xs">src-tauri/google_oauth_client.json</code>
			and rebuild, or save it here and reopen settings:
			<code class="block mt-1 p-2 rounded-sm bg-black/20 text-xs break-all select-text">{status.clientFilePath}</code>
		</p>
	{:else if status?.connected}
		<p class="text-sm text-white/70">Connected. Calendar reminders keep working while the window is hidden in the {trayName}.</p>
	{/if}

	{#if message}
		<p class="text-sm text-white/90 break-words">{message}</p>
	{/if}
</section>
