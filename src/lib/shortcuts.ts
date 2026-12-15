/**
 * Every keyboard shortcut, defined once. Key handlers match against these, and the
 * cheat sheet (ShortcutsDialog) and aria-keyshortcuts are generated from them.
 *
 * A combo is modifiers and a key joined by "+", e.g. "Mod+Shift+Z" or "Alt+ArrowUp".
 * Mod is ⌘ on macOS and Ctrl elsewhere. Keys are KeyboardEvent.key values, plus "Space".
 */

/**
 * The OS the app was built for: the Tauri CLI sets TAURI_ENV_PLATFORM. Builds
 * without it (a plain `vite build`) ask the browser instead.
 */
export const platform: string =
	import.meta.env.TAURI_ENV_PLATFORM ??
	(typeof navigator === "undefined"
		? "unknown"
		: /Mac|iPhone|iPad/.test(navigator.userAgent)
			? "darwin"
			: /Windows/.test(navigator.userAgent)
				? "windows"
				: "linux");

export const isMac = platform === "darwin";

export type Scope = "anywhere" | "task" | "add" | "edit";

export interface Shortcut {
	/** Shown in the cheat sheet. Pairs like "Move up / down" match their keys in order. */
	action: string;
	scope: Scope;
	keys: string[];
	/** Extra combos that also work but aren't shown, e.g. "=" for "+". */
	aliases?: string[];
}

export const shortcuts = {
	// Anywhere
	toggleTimer: { scope: "anywhere", action: "Start / pause the timer", keys: ["Mod+Enter"] },
	newTask: { scope: "anywhere", action: "Add a task (N when nothing is focused)", keys: ["Mod+N", "N"] },
	undo: { scope: "anywhere", action: "Undo", keys: ["Mod+Z"] },
	redo: { scope: "anywhere", action: "Redo", keys: ["Mod+Shift+Z"], aliases: ["Ctrl+Y"] },
	settings: { scope: "anywhere", action: "Settings", keys: ["Mod+,"] },
	stats: { scope: "anywhere", action: "Stats", keys: ["Mod+I"] },
	shop: { scope: "anywhere", action: "Shop (spend XP)", keys: ["Mod+S"] },
	help: { scope: "anywhere", action: "This list", keys: ["?"] },

	// On a focused task
	complete: { scope: "task", action: "Complete it", keys: ["Space"] },
	edit: { scope: "task", action: "Edit its name and notes", keys: ["Enter"] },
	estimate: { scope: "task", action: "Raise / lower the estimate", keys: ["+", "-"], aliases: ["=", "_"] },
	delete: { scope: "task", action: "Delete it", keys: ["Backspace"], aliases: ["Delete"] },
	focus: { scope: "task", action: "Previous / next task", keys: ["ArrowUp", "ArrowDown"] },
	move: { scope: "task", action: "Move it up / down (the top task is current)", keys: ["Alt+ArrowUp", "Alt+ArrowDown"] },
	moveToEdge: { scope: "task", action: "Move it to the top / bottom", keys: ["Alt+Shift+ArrowUp", "Alt+Shift+ArrowDown"] },
	exit: { scope: "task", action: "Go to “Add a task…”", keys: ["Escape"] },

	// In "Add a task…"
	addTask: { scope: "add", action: "Add the task", keys: ["Enter"] },
	newLine: { scope: "add", action: "New line (lines after the first become notes)", keys: ["Shift+Enter"] },
	clear: { scope: "add", action: "Clear the text", keys: ["Escape"] },
	toLastTask: { scope: "add", action: "Go to the last task (when empty)", keys: ["ArrowUp"] },

	// Editing a task
	saveEdit: { scope: "edit", action: "Save", keys: ["Enter"] },
	editNewLine: { scope: "edit", action: "New line (lines after the first are notes)", keys: ["Shift+Enter"] },
	cancelEdit: { scope: "edit", action: "Cancel", keys: ["Escape"] },
} satisfies Record<string, Shortcut>;

export type ShortcutId = keyof typeof shortcuts;

export const scopes: { scope: Scope; title: string }[] = [
	{ scope: "anywhere", title: "Anywhere" },
	{ scope: "task", title: "On a focused task" },
	{ scope: "add", title: "In “Add a task…”" },
	{ scope: "edit", title: "Editing a task" },
];

interface Combo {
	mod: boolean;
	ctrl: boolean;
	alt: boolean;
	shift: boolean;
	key: string;
}

function parse(combo: string): Combo {
	// Split on "+" that joins parts, so "+" and "Mod++" keep "+" as the key.
	const parts = combo.split(/\+(?=.)/);
	const key = parts.pop()!;
	return {
		mod: parts.includes("Mod"),
		ctrl: parts.includes("Ctrl"),
		alt: parts.includes("Alt"),
		shift: parts.includes("Shift"),
		key: key === "Space" ? " " : key,
	};
}

/** Symbols like "?" or "+" need Shift on some layouts, so Shift isn't checked for them. */
const isSymbol = (key: string) => key.length === 1 && !/[a-z0-9 ]/i.test(key);

function matchesCombo(event: KeyboardEvent, combo: Combo): boolean {
	if (event.key.toLowerCase() !== combo.key.toLowerCase()) return false;
	const meta = combo.mod && isMac;
	const ctrl = combo.ctrl || (combo.mod && !isMac);
	return (
		event.metaKey === meta &&
		event.ctrlKey === ctrl &&
		event.altKey === combo.alt &&
		(isSymbol(combo.key) || event.shiftKey === combo.shift)
	);
}

/**
 * Which of a shortcut's keys the event matches: its index in `keys` (aliases
 * count as the key they stand in for, by position), or -1 for none.
 */
export function matchIndex(event: KeyboardEvent, id: ShortcutId): number {
	const { keys, aliases = [] } = shortcuts[id] as Shortcut;
	for (const [i, combo] of keys.entries()) {
		if (matchesCombo(event, parse(combo))) return i;
	}
	for (const [i, combo] of aliases.entries()) {
		if (matchesCombo(event, parse(combo))) return Math.min(i, keys.length - 1);
	}
	return -1;
}

export const matches = (event: KeyboardEvent, id: ShortcutId) => matchIndex(event, id) !== -1;

const macSymbols: Record<string, string> = { Mod: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧" };
const otherNames: Record<string, string> = { Mod: "Ctrl", Ctrl: "Ctrl", Alt: "Alt", Shift: "Shift" };
const keyLabels: Record<string, string> = {
	Enter: "↵",
	ArrowUp: "↑",
	ArrowDown: "↓",
	Backspace: "⌫",
	Escape: "Esc",
	"-": "−",
};

/** The keys of a combo as shown to people, e.g. "Mod+Shift+Z" → ["⇧", "⌘", "Z"] on a Mac. */
export function displayKeys(combo: string): string[] {
	const parts = combo.split(/\+(?=.)/);
	const key = parts.pop()!;
	// Macs list modifiers in the order ⌃ ⌥ ⇧ ⌘.
	const order = isMac ? ["Ctrl", "Alt", "Shift", "Mod"] : ["Mod", "Ctrl", "Alt", "Shift"];
	const modifiers = order.filter((m) => parts.includes(m)).map((m) => (isMac ? macSymbols : otherNames)[m]);
	return [...modifiers, keyLabels[key] ?? (key.length === 1 ? key.toUpperCase() : key)];
}

const ariaNames: Record<string, string> = { Mod: isMac ? "Meta" : "Control", Ctrl: "Control", "+": "Plus", " ": "Space" };

/** An aria-keyshortcuts value for the given shortcuts. */
export function ariaKeys(...ids: ShortcutId[]): string {
	return ids
		.flatMap((id) => shortcuts[id].keys)
		.map((combo) =>
			combo
				.split(/\+(?=.)/)
				.map((part) => ariaNames[part] ?? part)
				.join("+"),
		)
		.join(" ");
}

/** A shortcut's first combo as a short hint, e.g. "⌘↵" on a Mac and "Ctrl+↵" elsewhere. */
export const hint = (id: ShortcutId) => displayKeys(shortcuts[id].keys[0]).join(isMac ? "" : "+");
