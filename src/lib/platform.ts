import { isMac } from "./shortcuts";

export { isMac };

/** Fixed at build time, like isMac. */
export const isWindows = import.meta.env.TAURI_ENV_PLATFORM === "windows";

/** What people call the place the tray icon lives. */
export const trayName = isMac ? "menu bar" : "system tray";
