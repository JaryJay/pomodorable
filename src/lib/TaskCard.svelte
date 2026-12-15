<script lang="ts">
	import { tick } from "svelte";
	import { ariaKeys, matches, matchIndex } from "./shortcuts";
	import { invoke } from "@tauri-apps/api/core";
	import { parseTaskText, taskText, type Task } from "./tasks";
	import MaterialSymbolsDragIndicator from "~icons/material-symbols/drag-indicator";
	import MaterialSymbolsCheckCircleRounded from "~icons/material-symbols/check-circle-rounded";
	import MaterialSymbolsEventOutline from "~icons/material-symbols/event-outline";
	import MaterialSymbolsDeleteOutline from "~icons/material-symbols/delete-outline";
	import MaterialSymbolsAddRounded from "~icons/material-symbols/add-rounded";
	import MaterialSymbolsRemoveRounded from "~icons/material-symbols/remove-rounded";
	import MaterialSymbolsTimerOutline from "~icons/material-symbols/timer-outline";

	let {
		task = $bindable(),
		current,
		dragged = false,
		onupdate,
		onchange,
		ondelete,
		oncomplete,
		onfocusmove,
		onmove,
		onexit,
		ondragstart,
		ondragend,
		ondragover,
	}: {
		task: Task;
		/** The top task: the one pomodoros count toward. */
		current: boolean;
		dragged?: boolean;
		/** The user edited the task (undoable). The parent applies the patch. */
		onupdate?: (patch: Partial<Task>) => void;
		/** The task was changed in place and should be saved (not undoable). */
		onchange?: () => void;
		/** `keyboard` is true when the delete came from a key press, so focus should move on. */
		ondelete?: (options: { keyboard: boolean }) => void;
		/** Checking a task off completes it, which removes it (undoable). */
		oncomplete?: (options: { keyboard: boolean }) => void;
		/** Move keyboard focus to the previous (-1) or next (+1) task. */
		onfocusmove?: (delta: -1 | 1) => void;
		/** Moves the task by `delta` places; ±Infinity moves it to the top or bottom. */
		onmove?: (delta: number) => void;
		/** Esc on the card: leave the list for the "Add a task…" field. */
		onexit?: () => void;
		ondragstart?: (event: DragEvent) => void;
		ondragend?: (event: DragEvent) => void;
		ondragover?: (event: DragEvent) => void;
	} = $props();

	let card: HTMLDivElement;
	let editor: HTMLTextAreaElement | undefined = $state();
	/** The text being edited (name, then notes), or null when not editing. */
	let editText: string | null = $state(null);
	const notesPreview = $derived(task.description?.trim() ?? "");

	/** Opens the editor: `name` selects the name, `end` puts the caret after the notes. */
	async function startEdit(caret: "name" | "end") {
		editText = taskText(task);
		await tick();
		if (!editor) return;
		editor.focus();
		if (caret === "name") editor.setSelectionRange(0, task.name.length);
		else editor.setSelectionRange(editor.value.length, editor.value.length);
	}

	/**
	 * Closes the editor, saving unless cancelled. The first line with text is the
	 * name; if everything was erased, the task is left as it was.
	 * Called directly, since a removed textarea doesn't reliably fire blur.
	 */
	function finishEdit({ save }: { save: boolean }) {
		if (editText === null) return;
		const { name, description } = parseTaskText(editText);
		editText = null;
		if (!save || !name) return;
		const patch: Partial<Task> = {};
		if (name !== task.name) patch.name = name;
		if (description !== (task.description ?? "")) patch.description = description;
		if (Object.keys(patch).length > 0) onupdate?.(patch); // one undo step for both
	}

	function onEditorKeyDown(event: KeyboardEvent) {
		// Shift+Enter (editNewLine) is left to the textarea.
		if (matches(event, "saveEdit") && !event.isComposing) {
			event.preventDefault();
			finishEdit({ save: true });
			card.focus();
		} else if (matches(event, "cancelEdit")) {
			event.preventDefault();
			finishEdit({ save: false });
			card.focus();
		}
	}

	function onDragStart(event: DragEvent) {
		const rect = card.getBoundingClientRect();
		event.dataTransfer?.setDragImage(card, event.clientX - rect.x, event.clientY - rect.y);
		ondragstart?.(event);
	}

	function onDragOver(event: DragEvent) {
		event.preventDefault();
		ondragover?.(event);
	}

	/** Shortcuts while the card itself (not one of its controls) has focus. */
	function onCardKeyDown(event: KeyboardEvent) {
		if (event.target !== card) return;
		const up = (i: number) => (i === 0 ? -1 : 1);
		let i: number;
		if (matches(event, "complete")) oncomplete?.({ keyboard: true });
		else if ((i = matchIndex(event, "estimate")) !== -1) (i === 0 ? increment : decrement)();
		else if (matches(event, "delete")) ondelete?.({ keyboard: true });
		else if (matches(event, "edit")) startEdit("name");
		else if (matches(event, "exit")) onexit?.();
		else if ((i = matchIndex(event, "focus")) !== -1) onfocusmove?.(up(i));
		else if ((i = matchIndex(event, "move")) !== -1) onmove?.(up(i));
		else if ((i = matchIndex(event, "moveToEdge")) !== -1) onmove?.(up(i) * Infinity);
		else return;
		event.preventDefault();
	}

	const cardShortcuts = ariaKeys("complete", "edit", "estimate", "delete", "focus", "move", "moveToEdge", "exit");

	async function openCalendarEvent() {
		try {
			const url = await invoke<string | null>("open_calendar_event", {
				eventId: task.calendarEventId,
				url: task.calendarEventUrl ?? null,
			});
			// Remember links looked up for tasks created before links were stored.
			if (url && url !== task.calendarEventUrl) {
				task.calendarEventUrl = url;
				onchange?.();
			}
		} catch (error) {
			console.error(error);
		}
	}

	const setEstimate = (estimate: number | null) => onupdate?.({ estimatedPomodoros: estimate });

	const increment = () => setEstimate((task.estimatedPomodoros ?? 0) + 1);
	const decrement = () => {
		const e = task.estimatedPomodoros;
		setEstimate(e && e > 1 ? e - 1 : null);
	};

	const iconButton =
		"rounded-full p-0.5 text-white/60 hover:text-white hover:bg-white/15 transition-all";
	const revealOnHover = "opacity-0 group-hover:opacity-100 focus-visible:opacity-100";
</script>

<!-- The card is one keyboard stop with its own shortcuts (see onCardKeyDown); clicking or
     focusing it selects it. Inner controls are left out of the tab order. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex -->
<div
	bind:this={card}
	role="listitem"
	tabindex="0"
	data-task-card
	aria-label="{task.name}{current ? ', current task' : ''}"
	aria-keyshortcuts={cardShortcuts}
	onkeydown={onCardKeyDown}
	class="group flex flex-col gap-2 p-3 pl-1 text-left rounded-md border bg-clip-padding backdrop-blur-[2px] shadow-lg transition-all outline-hidden focus-visible:ring-2 focus-visible:ring-white/80 {current
		? 'bg-indigo-200/55 border-white/50 py-4'
		: 'bg-indigo-300/40 border-indigo-200/40'}"
	class:opacity-30={dragged}
	ondragover={onDragOver}
>
	<div class="flex items-center gap-2">
	<div
		class="cursor-move self-stretch flex items-center"
		draggable="true"
		role="img"
		aria-label="Drag to reorder"
		ondragstart={onDragStart}
		ondragend={(event) => ondragend?.(event)}
	>
		<MaterialSymbolsDragIndicator class="text-lg opacity-60 hover:opacity-100 transition-all" />
	</div>

	<button
		onclick={(event) => {
			event.stopPropagation(); // don't select a task that's being completed
			oncomplete?.({ keyboard: false });
		}}
		tabindex="-1"
		title="Complete task"
		aria-label="Complete task"
		class="shrink-0 group/check"
	>
		<MaterialSymbolsCheckCircleRounded
			class="text-2xl text-white/25 group-hover/check:text-white/70 group-hover/check:scale-110 transition-all"
		/>
	</button>

	{#if editText !== null}
		<!-- One box for both: the first line is the name, later lines the notes. -->
		<textarea
			bind:this={editor}
			bind:value={editText}
			rows={editText.split("\n").length}
			onblur={() => finishEdit({ save: true })}
			onkeydown={onEditorKeyDown}
			aria-label="Task name, then notes on later lines"
			aria-keyshortcuts={ariaKeys("saveEdit", "editNewLine", "cancelEdit")}
			class="min-w-0 grow resize-none bg-black/15 outline-hidden rounded-xs px-1 -mx-1"
		></textarea>
	{:else}
		<!-- Clicking the text edits it; the card's Enter shortcut does the same. -->
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
		<div class="min-w-0 grow flex flex-col cursor-text" onclick={() => startEdit("end")}>
			<span class="truncate {current ? 'font-semibold' : ''}">{task.name}</span>
			{#if notesPreview}
				<span class="line-clamp-2 whitespace-pre-line text-xs text-white/60">{notesPreview}</span>
			{/if}
		</div>
	{/if}

	{#if task.calendarEventId}
		<button
			onclick={openCalendarEvent}
			tabindex="-1"
			title="Synced with Google Calendar — open event"
			aria-label="Open event in Google Calendar"
			class="inline-flex shrink-0 rounded-full p-0.5 text-white/60 hover:text-white hover:bg-white/15 transition-all"
		>
			<MaterialSymbolsEventOutline class="text-base" />
		</button>
	{/if}

	<div class="flex items-center gap-0.5 shrink-0">
		<button onclick={decrement} tabindex="-1" aria-label="Decrease estimate" title="Decrease estimate" class="{iconButton} {revealOnHover}">
			<MaterialSymbolsRemoveRounded class="text-base" />
		</button>
		<span
			class="min-w-12 text-center tabular-nums"
			title={task.estimatedPomodoros
				? `${task.completedPomodoros} of ${task.estimatedPomodoros} estimated pomodoros done`
				: `${task.completedPomodoros} pomodoros done`}
		>
			{#if task.estimatedPomodoros}
				{task.completedPomodoros} / {task.estimatedPomodoros}
			{:else}
				<span class="inline-flex items-center gap-0.5">
					{task.completedPomodoros}
					<MaterialSymbolsTimerOutline class="text-sm text-white/60" aria-hidden="true" />
				</span>
			{/if}
		</span>
		<button onclick={increment} tabindex="-1" aria-label="Increase estimate" title="Increase estimate" class="{iconButton} {revealOnHover}">
			<MaterialSymbolsAddRounded class="text-base" />
		</button>
	</div>

	<button
		onclick={(event) => {
			event.stopPropagation(); // don't select a task that's being deleted
			ondelete?.({ keyboard: false });
		}}
		tabindex="-1"
		aria-label="Delete task"
		title="Delete task"
		class="{iconButton} {revealOnHover} shrink-0"
	>
		<MaterialSymbolsDeleteOutline class="text-lg" />
	</button>
	</div>

</div>
