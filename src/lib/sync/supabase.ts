import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";

/**
 * The Pomodorable accounts backend. The publishable key is meant to ship in
 * apps: what each user can read and change is enforced by row-level security
 * (supabase/migrations/), not by keeping this key secret.
 */
const SUPABASE_URL = "https://xkswgarbyjasresfkpcx.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_tXIXcgyXTkUPR1lPiNBa0w_PRyItoPV";

export const supabase = createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
	auth: {
		// Keep the session in the webview's storage and refresh it in the background.
		persistSession: true,
		autoRefreshToken: true,
		// Sign-in goes through the app (Google's ID token), never a redirect back here.
		detectSessionInUrl: false,
	},
});
