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

/** A change queued by the Rust side from Google Calendar (calendar -> app only). */
export type CalendarChange =
	| { kind: "created", eventId: string, name: string, start: string, end: string, url: string | null }
	| { kind: "renamed", eventId: string, name: string }
	| { kind: "deleted", eventId: string };

/**
 * A task as one block of text, the way it's typed and edited: the first line is
 * its name and any further lines are its notes.
 */
export const taskText = (task: Pick<Task, "name" | "description">) =>
	task.description ? `${task.name}\n${task.description}` : task.name;

/**
 * Splits typed text into a name (first line) and notes (the rest). The name is
 * empty if the first line is blank: notes never silently become the name.
 */
export function parseTaskText(text: string): { name: string; description: string } {
	const [firstLine, ...rest] = text.trimEnd().split("\n");
	return {
		name: firstLine.trim(),
		description: rest.join("\n").replace(/^\s*\n/, "").trimEnd(),
	};
}
