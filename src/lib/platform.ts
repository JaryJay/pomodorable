import { isMac } from "./shortcuts";

export { isMac };

/** What people call the place the tray icon lives. */
export const trayName = isMac ? "menu bar" : "system tray";
