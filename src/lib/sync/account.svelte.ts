import { invoke } from "@tauri-apps/api/core";
import type { User } from "@supabase/supabase-js";
import { supabase } from "./supabase";

/**
 * The Pomodorable account. Signing in is optional: without it everything stays
 * on this device, as before. Signed in, tasks, history, settings, purchases and
 * the timer sync across devices.
 */

export interface Profile {
	displayName: string | null;
	avatarUrl: string | null;
}

export const account: {
	/** Undefined until the saved session has been checked. */
	user: User | null | undefined;
	profile: Profile | null;
	busy: boolean;
	error: string | null;
} = $state({ user: undefined, profile: null, busy: false, error: null });

function setUser(user: User | null) {
	if (user?.id === account.user?.id && account.user !== undefined) {
		account.user = user;
		return;
	}
	account.user = user;
	const meta = user?.user_metadata ?? {};
	account.profile = user
		? {
				displayName: meta.full_name ?? meta.name ?? user.email ?? null,
				avatarUrl: meta.avatar_url ?? meta.picture ?? null,
			}
		: null;
}

/** Loads the saved session and follows sign-ins and sign-outs. Returns a function that stops. */
export function watchAccount(): () => void {
	supabase.auth
		.getSession()
		.then(({ data }) => setUser(data.session?.user ?? null))
		.catch((e) => {
			console.error(e);
			setUser(null);
		});
	const { data } = supabase.auth.onAuthStateChange((_event, session) => setUser(session?.user ?? null));
	return () => data.subscription.unsubscribe();
}

/** Opens Google sign-in in the browser, then signs in to the account with it. */
export async function signIn() {
	account.busy = true;
	account.error = null;
	try {
		const token = await invoke<string>("account_google_id_token");
		const { error } = await supabase.auth.signInWithIdToken({ provider: "google", token });
		if (error) throw error;
	} catch (e) {
		account.error = e instanceof Error ? e.message : String(e);
	} finally {
		account.busy = false;
	}
}

/**
 * Signs out of the account on this device (just the session: see
 * sync's signOutOfAccount for the data). False if it didn't work.
 */
export async function endSession(): Promise<boolean> {
	const { error } = await supabase.auth.signOut({ scope: "local" });
	if (error) account.error = error.message;
	return !error;
}
