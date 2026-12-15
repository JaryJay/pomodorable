/// <reference types="svelte" />
/// <reference types="vite/client" />
/// <reference types="unplugin-icons/types/svelte5" />

interface ImportMetaEnv {
	/** The OS the app is built for, set by the Tauri CLI: "darwin", "windows", "linux", … */
	readonly TAURI_ENV_PLATFORM?: string;
}
