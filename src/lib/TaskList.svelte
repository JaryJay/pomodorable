<script lang="ts">
    import { invoke } from "@tauri-apps/api/core";
    import { listen } from "@tauri-apps/api/event";
    import { onMount, tick } from "svelte";
    import TaskCard from "./TaskCard.svelte";
    import MaterialSymbolsAddRounded from "~icons/material-symbols/add-rounded";
    import type { CalendarChange, Task } from "./tasks";
    import { getTimer, type PomodoroCompleted } from "./timer";
    import { settings } from "./appSettings.svelte";
    import { History } from "./history";

    const UNDO_TOAST_MS = 5000;

    let currentTask: Task | null = $state(null);
    let draggedTaskIndex: number = $state(-1);
    let tasks: Task[] = $state([]);
    /** Set once saved tasks and the timer's current task have been restored. */
    let loaded = $state(false);
    let newTaskName = $state("");
    /** Undo/redo for the user's own edits (not calendar sync or pomodoro counts). */
    const history = new History();
    /** Name of the last deleted task, shown with an Undo button while that delete is the latest action. */
    let recentlyRemoved: { name: string; verb: "Deleted" | "Completed" } | null = $state(null);
    let toastTimer: ReturnType<typeof setTimeout> | undefined;
    /** Task order when a drag started, to record the reorder for undo. */
    let orderBeforeDrag: number[] = [];
    let listElement: HTMLDivElement;
    let addInput: HTMLTextAreaElement;

    async function loadUserSettings() {
        try {
            const result = await invoke<string>("load_tasks");
            if (result) tasks = JSON.parse(result) as Task[];
        } catch (error) {
            console.error(error);
        }
    }

    function save() {
        invoke("save_data", { data: JSON.stringify(tasks) }).catch(console.error);
        reportLinkedEvents();
    }

    /** Tells the Rust side which calendar events have tasks, so it can sync renames and deletes. */
    function reportLinkedEvents() {
        const events = Object.fromEntries(
            tasks
                .filter((t) => t.calendarEventId)
                .map((t) => [t.calendarEventId, t.calendarEventName ?? t.name]),
        );
        invoke("set_linked_calendar_events", { events }).catch(console.error);
    }

    /** Pomodoros that fit in an event's length (pomodoro time only, no breaks), at least 1. */
    function estimateFromDuration(start: string, end: string): number {
        const minutes = (Date.parse(end) - Date.parse(start)) / 60_000;
        return Math.max(1, Math.ceil(minutes / settings.pomodoroMinutes));
    }

    /** Applies changes the Rust side queued from Google Calendar. */
    async function pullCalendarChanges() {
        let changes: CalendarChange[];
        try {
            changes = await invoke<CalendarChange[]>("take_calendar_changes");
        } catch (error) {
            console.error(error);
            return;
        }
        if (changes.length === 0) return;

        changes.forEach((change, i) => {
            const task = tasks.find((t) => t.calendarEventId === change.eventId);
            switch (change.kind) {
                case "created":
                    if (task) return;
                    tasks.push({
                        id: Date.now() + i,
                        name: change.name,
                        description: "",
                        estimatedPomodoros: estimateFromDuration(change.start, change.end),
                        completedPomodoros: 0,
                        done: false,
                        calendarEventId: change.eventId,
                        calendarEventName: change.name,
                        calendarEventUrl: change.url ?? undefined,
                    });
                    if (tasks.length == 1) currentTask = tasks[0];
                    break;
                case "renamed":
                    if (!task) return;
                    // Keep names the user changed themselves.
                    if (task.name === (task.calendarEventName ?? task.name)) {
                        task.name = change.name;
                    }
                    task.calendarEventName = change.name;
                    break;
                case "deleted":
                    if (!task) return;
                    if (currentTask === task) currentTask = null;
                    tasks = tasks.filter((t) => t !== task);
                    break;
            }
        });
        save();
    }

    /** Credits a finished pomodoro to the task it ran for. */
    function onPomodoroCompleted(completed: PomodoroCompleted) {
        const task = completed.taskId === null ? undefined : findTask(completed.taskId);
        if (!task) return;
        task.completedPomodoros++;
        save();
    }

    // Tell the timer which task pomodoros count toward (also used for history).
    $effect(() => {
        if (!loaded) return;
        const task = currentTask ? { id: currentTask.id, name: currentTask.name } : null;
        invoke("timer_set_current_task", { task }).catch(console.error);
    });

    onMount(() => {
        const unlisteners: (() => void)[] = [];
        let destroyed = false;
        (async () => {
            await loadUserSettings();
            const timer = await getTimer();
            currentTask = tasks.find((t) => t.id === timer.currentTaskId) ?? null;
            loaded = true;

            // Listen before the first pull so no queued task is missed.
            for (const stop of await Promise.all([
                listen("calendar-tasks-pending", pullCalendarChanges),
                listen<PomodoroCompleted>("pomodoro-completed", (event) => onPomodoroCompleted(event.payload)),
            ])) {
                if (destroyed) stop();
                else unlisteners.push(stop);
            }
            if (destroyed) return;
            reportLinkedEvents();
            await pullCalendarChanges();
        })().catch(console.error);

        return () => {
            destroyed = true;
            unlisteners.forEach((stop) => stop());
        };
    });

    // --- Editing helpers. They find tasks by ID, so undo still works after
    // calendar sync or other edits have changed the list in between.

    const findTask = (id: number) => tasks.find((t) => t.id === id);

    function insertTask(task: Task, index: number) {
        tasks.splice(Math.min(index, tasks.length), 0, task);
        if (tasks.length == 1) currentTask = tasks[0];
    }

    function removeTask(id: number) {
        if (currentTask?.id === id) currentTask = null;
        tasks = tasks.filter((t) => t.id !== id);
    }

    function applyOrder(ids: number[]) {
        const ordered = ids.map(findTask).filter((t): t is Task => !!t);
        tasks = [...ordered, ...tasks.filter((t) => !ids.includes(t.id))];
    }

    /** Records an action for undo and saves. */
    function commit(undo: () => void, redo: () => void) {
        history.record({ undo, redo });
        recentlyRemoved = null;
        save();
    }

    // --- User actions, each undoable.

    /** Adds the typed task: its first line is the name, any further lines its notes. */
    function addTaskFromInput(event: SubmitEvent) {
        event.preventDefault();
        const [firstLine, ...rest] = newTaskName.trim().split("\n");
        const name = firstLine.trim();
        if (!name) return;
        const task: Task = {
            id: Date.now(),
            name,
            description: rest.join("\n").replace(/^\s*\n/, "").trimEnd(),
            estimatedPomodoros: null,
            completedPomodoros: 0,
            done: false,
        };
        const index = tasks.length;
        insertTask(task, index);
        newTaskName = ""; // the input keeps focus for the next task
        commit(
            () => removeTask(task.id),
            () => insertTask(structuredClone(task), index),
        );
    }

    /** Focuses the card at `index` after the DOM updates; past the end focuses "Add a task…". */
    async function focusCard(index: number) {
        await tick();
        const cards = listElement.querySelectorAll<HTMLElement>("[data-task-card]");
        if (cards.length === 0 || index >= cards.length) addInput.focus();
        else cards[Math.max(0, index)]?.focus();
    }

    function moveTask(index: number, delta: -1 | 1, { focus = true }: { focus?: boolean } = {}) {
        const target = index + delta;
        if (target < 0 || target >= tasks.length) return;
        const before = tasks.map((t) => t.id);
        const reordered = [...tasks];
        [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
        tasks = reordered;
        const after = tasks.map((t) => t.id);
        commit(
            () => applyOrder(before),
            () => applyOrder(after),
        );
        if (focus) focusCard(target);
    }

    function onAddInputKeyDown(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            // Enter adds the task; Shift+Enter adds a line (later lines become notes).
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
        } else if (event.key === "ArrowUp" && newTaskName === "" && tasks.length > 0) {
            event.preventDefault();
            focusCard(tasks.length - 1);
        } else if (event.key === "Escape" && newTaskName !== "") {
            event.preventDefault();
            newTaskName = "";
        }
    }

    /** Removes a task, undoably. Completing a task removes it too: its pomodoros live on in history. */
    function deleteTask(
        index: number,
        { keyboard, verb = "Deleted" }: { keyboard: boolean; verb?: "Deleted" | "Completed" },
    ) {
        const snapshot = $state.snapshot(tasks[index]) as Task;
        removeTask(snapshot.id);
        commit(
            () => insertTask(structuredClone(snapshot), index),
            () => removeTask(snapshot.id),
        );

        recentlyRemoved = { name: snapshot.name, verb };
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => (recentlyRemoved = null), UNDO_TOAST_MS);

        // Keep keyboard users on the list: focus the task that took its place.
        if (keyboard) focusCard(Math.min(index, tasks.length - 1));
    }

    function updateTask(id: number, patch: Partial<Task>) {
        const task = findTask(id);
        if (!task) return;
        const before = Object.fromEntries(
            Object.keys(patch).map((key) => [key, $state.snapshot(task[key as keyof Task])]),
        ) as Partial<Task>;
        Object.assign(task, patch);
        commit(
            () => Object.assign(findTask(id) ?? {}, before),
            () => Object.assign(findTask(id) ?? {}, patch),
        );
    }

    function onDragStart(index: number) {
        draggedTaskIndex = index;
        orderBeforeDrag = tasks.map((t) => t.id);
    }

    function onDragEnd() {
        draggedTaskIndex = -1;
        const before = orderBeforeDrag;
        const after = tasks.map((t) => t.id);
        if (before.join() === after.join()) return;
        commit(
            () => applyOrder(before),
            () => applyOrder(after),
        );
    }

    function undo() {
        recentlyRemoved = null;
        if (history.undo()) save();
    }

    function redo() {
        recentlyRemoved = null;
        if (history.redo()) save();
    }

    /** True if a key press belongs to a text field with text in it, or to a dialog. */
    function belongsElsewhere(target: EventTarget | null): boolean {
        if (target instanceof Element && target.closest('[role="dialog"]')) return true;
        return (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) && target.value !== "";
    }

    function onWindowKeyDown(event: KeyboardEvent) {
        // Cmd+N (Ctrl+N elsewhere) from anywhere, or plain N with nothing focused: new task.
        const noFocus = event.target === document.body || event.target === document.documentElement;
        const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
        const isNewTask =
            event.key.toLowerCase() === "n" &&
            (((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) || (plain && noFocus));
        if (isNewTask) {
            if (event.target instanceof Element && event.target.closest('[role="dialog"]')) return;
            event.preventDefault();
            addInput.focus();
            return;
        }

        // Option+Up/Down (Alt elsewhere) moves the current task, like moving a line in VS Code.
        // A focused card handles this itself; this covers the current task when it isn't focused.
        const isArrow = event.key === "ArrowUp" || event.key === "ArrowDown";
        if (isArrow && event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
            if (event.defaultPrevented || belongsElsewhere(event.target) || !currentTask) return;
            const index = tasks.findIndex((t) => t.id === currentTask?.id);
            if (index === -1) return;
            event.preventDefault();
            moveTask(index, event.key === "ArrowUp" ? -1 : 1, { focus: false });
            return;
        }

        if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
        const key = event.key.toLowerCase();
        const isUndo = key === "z" && !event.shiftKey;
        const isRedo = (key === "z" && event.shiftKey) || (key === "y" && event.ctrlKey);
        if (!isUndo && !isRedo) return;

        // Leave text undo to text fields that have text in them.
        if (belongsElsewhere(event.target)) return;
        event.preventDefault();
        if (isUndo) undo();
        else redo();
    }

    function onDragOver(i: number) {
        if (draggedTaskIndex == -1) return;
        // Move the dragged task to the new position
        if (draggedTaskIndex < i) {
            tasks = [
                ...tasks.slice(0, draggedTaskIndex),
                ...tasks.slice(draggedTaskIndex + 1, i + 1),
                tasks[draggedTaskIndex],
                ...tasks.slice(i + 1),
            ];
        } else if (draggedTaskIndex > i) {
            tasks = [
                ...tasks.slice(0, i),
                tasks[draggedTaskIndex],
                ...tasks.slice(i, draggedTaskIndex),
                ...tasks.slice(draggedTaskIndex + 1),
            ];
        }
        draggedTaskIndex = i;
    }
</script>

<svelte:window onkeydown={onWindowKeyDown} />

<div class="p-4 md:p-6 lg:p-8 space-y-4 bg-indigo-300/20 border-indigo-100/20 glass-morphism" class:cursor-grabbing={draggedTaskIndex != -1}>
    <div class="flex justify-between w-full">
        <h2 class="text-lg">Task List</h2>
    </div>
    <div
        bind:this={listElement}
        class="space-y-2"
        role="list"
        ondragover={(event) => event.preventDefault()}
        ondragenter={(event) => event.preventDefault()}
    >
        {#each tasks as task, i (task.id)}
            <TaskCard
                bind:task={tasks[i]}
                selected={task == currentTask}
                dragged={draggedTaskIndex == i}
                onselect={() => (currentTask = task)}
                onupdate={(patch) => updateTask(task.id, patch)}
                onchange={save}
                ondelete={(options) => deleteTask(i, options)}
                oncomplete={(options) => deleteTask(i, { ...options, verb: "Completed" })}
                onfocusmove={(delta) => focusCard(i + delta)}
                onmove={(delta) => moveTask(i, delta)}
                onexit={() => addInput.focus()}
                ondragstart={() => onDragStart(i)}
                ondragend={onDragEnd}
                ondragover={() => onDragOver(i)}
            />
        {/each}
    </div>

    <form
        onsubmit={addTaskFromInput}
        class="flex items-center gap-2 p-3 rounded-md border border-dashed border-white/30 focus-within:border-white/60 focus-within:bg-black/10 transition-all"
    >
        <MaterialSymbolsAddRounded class="text-xl text-white/60 shrink-0 self-start" />
        <!-- Grows a row per line; Shift+Enter adds lines, which become the task's notes. -->
        <textarea
            bind:this={addInput}
            bind:value={newTaskName}
            onkeydown={onAddInputKeyDown}
            rows={newTaskName.split("\n").length}
            placeholder="Add a task…  (⌘N)"
            aria-label="New task: first line is the name, further lines are notes"
            aria-keyshortcuts="Meta+N N Shift+Enter"
            class="min-w-0 grow resize-none bg-transparent outline-hidden placeholder:text-white/50"
        ></textarea>
    </form>

    {#if recentlyRemoved !== null}
        <div role="status" class="flex items-center justify-between gap-4 rounded-md bg-black/30 px-3 py-2 text-sm">
            <span class="truncate">{recentlyRemoved.verb} “{recentlyRemoved.name}”</span>
            <button onclick={undo} class="shrink-0 font-semibold hover:underline underline-offset-2">
                Undo
            </button>
        </div>
    {/if}
</div>
