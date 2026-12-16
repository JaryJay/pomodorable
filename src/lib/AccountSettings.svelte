<script lang="ts">
	import MaterialSymbolsAccountCircleOutline from "~icons/material-symbols/account-circle-outline";
	import { account, signIn } from "./sync/account.svelte";
	import { signOutOfAccount, syncStatus } from "./sync/engine.svelte";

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
			<!-- Drawn to Google's sign-in branding guidelines (light theme). -->
			<button
				onclick={signIn}
				disabled={account.busy}
				class="flex h-10 shrink-0 items-center gap-2.5 rounded-full border border-[#747775] bg-white px-3 text-sm font-medium text-[#1f1f1f] transition-all hover:bg-[#f2f2f2] hover:shadow-sm disabled:opacity-60"
			>
				<svg class="size-5 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
					<path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
					<path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
					<path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
					<path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
				</svg>
				{account.busy ? "Waiting for Google…" : "Sign in with Google"}
			</button>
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
