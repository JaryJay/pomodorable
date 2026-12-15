import { isMac, platform } from "./shortcuts";

export { isMac };

export const isWindows = platform === "windows";

/** What people call the place the tray icon lives. */
export const trayName = isMac ? "menu bar" : "system tray";
