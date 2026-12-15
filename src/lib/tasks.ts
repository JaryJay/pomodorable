export interface Task {
	id: number,
	name: string,
	description: string,
	/** Optional estimate; `null` (or missing) means no estimate. */
	estimatedPomodoros?: number | null,
	completedPomodoros: number,
	done: boolean,
	/** Set when the task was created from a Google Calendar event. */
	calendarEventId?: string,
	/**
	 * The event name the task last got from Google Calendar. A calendar rename
	 * only renames the task if the task's name still matches this.
	 */
	calendarEventName?: string,
	/** Link to the event in Google Calendar. */
	calendarEventUrl?: string,
}

/**
 * A new task id: milliseconds with three random digits, so two devices never
 * make the same one (still well within a safe integer).
 */
export const newTaskId = () => Date.now() * 1000 + Math.floor(Math.random() * 1000);

/** A change queued by the Rust side from Google Calendar (calendar -> app only). */
export type CalendarChange =
	| { kind: "created", eventId: string, name: string, notes: string, start: string, end: string, url: string | null }
	| { kind: "renamed", eventId: string, name: string }
	| { kind: "deleted", eventId: string };

/**
 * A task as one block of text, the way it's typed and edited: the first line is
 * its name and any further lines are its notes.
 */
export const taskText = (task: Pick<Task, "name" | "description">) =>
	task.description ? `${task.name}\n${task.description}` : task.name;

/**
 * Splits typed text into a name (the first line with text) and notes (the rest).
 * The name is empty only if there's no text at all.
 */
export function parseTaskText(text: string): { name: string; description: string } {
	const [firstLine, ...rest] = text.trim().split("\n");
	return {
		name: firstLine.trim(),
		description: rest.join("\n").replace(/^\s*\n/, "").trimEnd(),
	};
}
