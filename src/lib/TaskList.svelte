<script lang="ts">
    import { invoke } from "@tauri-apps/api/core";
    import { listen } from "@tauri-apps/api/event";
    import { onMount } from "svelte";
    import TaskCard from "./TaskCard.svelte";
    import MaterialSymbolsAddRounded from "~icons/material-symbols/add-rounded";
    import type { CalendarChange, Task } from "./tasks";
    import { completedPomodoroCount } from "./store";
    import { settings } from "./appSettings.svelte";
    import { History } from "./history";

    const UNDO_TOAST_MS = 5000;

    let currentTask: Task | null = $state(null);
    let draggedTaskIndex: number = $state(-1);
    let tasks: Task[] = $state([]);
    let newTaskName = $state("");
    /** Undo/redo for the user's own edits (not calendar sync or pomodoro counts). */
    const history = new History();
    /** Name of the last deleted task, shown with an Undo button while that delete is the latest action. */
    let recentlyDeletedName: string | null = $state(null);
    let toastTimer: ReturnType<typeof setTimeout> | undefined;
    /** Task order when a drag started, to record the reorder for undo. */
    let orderBeforeDrag: number[] = [];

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

    onMount(() => {
        let unlisten: (() => void) | undefined;
        let destroyed = false;
        (async () => {
            await loadUserSettings();
            // Listen before the first pull so no queued task is missed.
            const stop = await listen("calendar-tasks-pending", pullCalendarChanges);
            if (destroyed) return stop();
            unlisten = stop;
            reportLinkedEvents();
            await pullCalendarChanges();
        })();

        const unsubscribe = completedPomodoroCount.subscribe(() => {
            if (!currentTask) return;
            currentTask.completedPomodoros++;
            save();
        });
        return () => {
            destroyed = true;
            unlisten?.();
            unsubscribe();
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
        recentlyDeletedName = null;
        save();
    }

    // --- User actions, each undoable.

    function addTaskFromInput(event: SubmitEvent) {
        event.preventDefault();
        const name = newTaskName.trim();
        if (!name) return;
        const task: Task = {
            id: Date.now(),
            name,
            description: "",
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

    function deleteTask(index: number) {
        const snapshot = $state.snapshot(tasks[index]) as Task;
        removeTask(snapshot.id);
        commit(
            () => insertTask(structuredClone(snapshot), index),
            () => removeTask(snapshot.id),
        );

        recentlyDeletedName = snapshot.name;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => (recentlyDeletedName = null), UNDO_TOAST_MS);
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
        recentlyDeletedName = null;
        if (history.undo()) save();
    }

    function redo() {
        recentlyDeletedName = null;
        if (history.redo()) save();
    }

    function onWindowKeyDown(event: KeyboardEvent) {
        if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
        const key = event.key.toLowerCase();
        const isUndo = key === "z" && !event.shiftKey;
        const isRedo = (key === "z" && event.shiftKey) || (key === "y" && event.ctrlKey);
        if (!isUndo && !isRedo) return;

        // Leave text undo to text fields that have text in them.
        const target = event.target;
        if ((target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) && target.value !== "") {
            return;
        }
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
                ondelete={() => deleteTask(i)}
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
        <MaterialSymbolsAddRounded class="text-xl text-white/60 shrink-0" />
        <input
            bind:value={newTaskName}
            placeholder="Add a task…"
            aria-label="New task name"
            class="min-w-0 grow bg-transparent outline-hidden placeholder:text-white/50"
        />
    </form>

    {#if recentlyDeletedName !== null}
        <div role="status" class="flex items-center justify-between gap-4 rounded-md bg-black/30 px-3 py-2 text-sm">
            <span class="truncate">Deleted “{recentlyDeletedName}”</span>
            <button onclick={undo} class="shrink-0 font-semibold hover:underline underline-offset-2">
                Undo
            </button>
        </div>
    {/if}
</div>
