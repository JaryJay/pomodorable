<script lang="ts">
	import MaterialSymbolsAccountCircleOutline from "~icons/material-symbols/account-circle-outline";
	import { account, signIn } from "./sync/account.svelte";
	import { signOutOfAccount, syncStatus } from "./sync/sync.svelte";

	/** Changes that hadn't synced when signing out was tried; signing out waits for a yes. */
	let unsynced = $state(0);

	async function signOut(anyway = false) {
		unsynced = await signOutOfAccount({ anyway });
	}

	const status = $derived(
		{
			off: "",
			syncing: "Syncing…",
			synced: "Synced with your other devices.",
			retrying: "Couldn't sync just now; trying again shortly.",
			offline: "Offline: changes will sync when you're back online.",
		}[syncStatus.state],
	);
</script>

<section class="space-y-3">
	<div class="flex items-start justify-between space-x-4">
		<div class="flex items-start space-x-3">
			{#if account.profile?.avatarUrl}
				<img src={account.profile.avatarUrl} alt="" class="size-7 shrink-0 rounded-full" referrerpolicy="no-referrer" />
			{:else}
				<MaterialSymbolsAccountCircleOutline class="text-2xl shrink-0 mt-0.5" />
			{/if}
			<div>
				<h3 class="font-semibold">Account</h3>
				{#if account.user}
					<p class="text-sm text-white/70">
						Signed in as <span class="text-white">{account.profile?.displayName}</span>{#if account.user.email && account.user.email !== account.profile?.displayName}{" "}({account.user.email}){/if}.
					</p>
					{#if status}<p class="text-sm text-white/70">{status}</p>{/if}
					<p class="text-sm text-white/70">
						Signing out takes your tasks, history and purchases off this device. They stay in your
						account.
					</p>
				{:else}
					<p class="text-sm text-white/70">
						Optional. Sign in to keep your tasks, history, settings and purchases on all your
						devices, and to buy things in the shop.
					</p>
				{/if}
			</div>
		</div>
		{#if account.user}
			<button
				onclick={() => signOut()}
				disabled={account.busy}
				class="shrink-0 rounded-md bg-black/20 px-3 py-1.5 text-sm hover:bg-black/30 disabled:opacity-50 transition-all"
				>Sign out</button
			>
		{:else if account.user === null}
			<button
				onclick={signIn}
				disabled={account.busy}
				class="shrink-0 rounded-md bg-white/90 px-3 py-1.5 text-sm font-semibold text-accent-900 hover:bg-white disabled:opacity-60 transition-all"
				>{account.busy ? "Waiting for Google…" : "Sign in with Google"}</button
			>
		{/if}
	</div>
	{#if unsynced > 0 && account.user}
		<div role="alert" class="flex items-center justify-between gap-4 rounded-xs bg-black/30 px-3 py-2 text-sm">
			<span>
				{unsynced === 1 ? "1 change hasn't" : `${unsynced} changes haven't`} reached your account yet.
				Signing out now loses {unsynced === 1 ? "it" : "them"}.
			</span>
			<span class="flex shrink-0 gap-2">
				<button onclick={() => (unsynced = 0)} class="rounded-md px-2 py-1 hover:bg-white/10">Cancel</button>
				<button onclick={() => signOut(true)} class="rounded-md bg-red-500/40 px-2 py-1 hover:bg-red-500/60"
					>Sign out anyway</button
				>
			</span>
		</div>
	{/if}
	{#if account.error}
		<p role="alert" class="rounded-xs bg-red-500/30 px-3 py-2 text-sm">{account.error}</p>
	{/if}
</section>
