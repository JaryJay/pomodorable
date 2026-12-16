<script lang="ts">
    import { onMount, tick } from "svelte";
    import TaskCard from "./TaskCard.svelte";
    import MaterialSymbolsAddRounded from "~icons/material-symbols/add-rounded";
    import { newTaskId, parseTaskText, type Task } from "./tasks";
    import { taskStore } from "./taskStore.svelte";
    import { History } from "./history";
    import { ariaKeys, hint, matches, matchIndex } from "./shortcuts";

    const UNDO_TOAST_MS = 5000;

    let draggedTaskIndex: number = $state(-1);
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

    onMount(() => taskStore.start());

    // Switching lists (signing in or out): undo can't reach back into the other one.
    $effect(() => {
        void taskStore.profile;
        history.clear();
        recentlyRemoved = null;
    });

    const save = () => taskStore.save();

    // --- Editing helpers. They find tasks by ID, so undo still works after
    // calendar sync or other edits have changed the list in between.

    const findTask = (id: number) => taskStore.tasks.find((t) => t.id === id);

    function insertTask(task: Task, index: number) {
        taskStore.tasks.splice(Math.min(index, taskStore.tasks.length), 0, task);
    }

    function removeTask(id: number) {
        taskStore.tasks = taskStore.tasks.filter((t) => t.id !== id);
    }

    function applyOrder(ids: number[]) {
        const ordered = ids.map(findTask).filter((t): t is Task => !!t);
        taskStore.tasks = [...ordered, ...taskStore.tasks.filter((t) => !ids.includes(t.id))];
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
        const { name, description } = parseTaskText(newTaskName);
        if (!name) return;
        const task: Task = {
            id: newTaskId(),
            name,
            description,
            estimatedPomodoros: null,
            completedPomodoros: 0,
            done: false,
        };
        const index = taskStore.tasks.length;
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

    /** Moves a task by `delta` places, undoably; ±Infinity moves it to the top or bottom. */
    function moveTask(index: number, delta: number, { focus = true }: { focus?: boolean } = {}) {
        const target = Math.max(0, Math.min(taskStore.tasks.length - 1, index + delta));
        if (target === index) return;
        const before = taskStore.tasks.map((t) => t.id);
        const reordered = [...taskStore.tasks];
        reordered.splice(target, 0, ...reordered.splice(index, 1));
        taskStore.tasks = reordered;
        const after = taskStore.tasks.map((t) => t.id);
        commit(
            () => applyOrder(before),
            () => applyOrder(after),
        );
        if (focus) focusCard(target);
    }

    function onAddInputKeyDown(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
        // Shift+Enter (newLine) is left to the textarea; later lines become notes.
        if (matches(event, "addTask") && !event.isComposing) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
        } else if (matches(event, "toLastTask") && newTaskName === "" && taskStore.tasks.length > 0) {
            event.preventDefault();
            focusCard(taskStore.tasks.length - 1);
        } else if (matches(event, "clear") && newTaskName !== "") {
            event.preventDefault();
            newTaskName = "";
        }
    }

    /** Removes a task, undoably. Completing a task removes it too: its pomodoros live on in history. */
    function deleteTask(
        index: number,
        { keyboard, verb = "Deleted" }: { keyboard: boolean; verb?: "Deleted" | "Completed" },
    ) {
        const snapshot = $state.snapshot(taskStore.tasks[index]) as Task;
        removeTask(snapshot.id);
        commit(
            () => insertTask(structuredClone(snapshot), index),
            () => removeTask(snapshot.id),
        );

        recentlyRemoved = { name: snapshot.name, verb };
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => (recentlyRemoved = null), UNDO_TOAST_MS);

        // Keep keyboard users on the list: focus the task that took its place.
        if (keyboard) focusCard(Math.min(index, taskStore.tasks.length - 1));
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
        orderBeforeDrag = taskStore.tasks.map((t) => t.id);
    }

    function onDragEnd() {
        draggedTaskIndex = -1;
        const before = orderBeforeDrag;
        const after = taskStore.tasks.map((t) => t.id);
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
        const inDialog = event.target instanceof Element && event.target.closest('[role="dialog"]');

        // New task: Cmd+N (Ctrl+N elsewhere) from anywhere, plain N only with nothing focused.
        const newTask = matchIndex(event, "newTask");
        const noFocus = event.target === document.body || event.target === document.documentElement;
        if (newTask !== -1 && (newTask === 0 || noFocus) && !inDialog) {
            event.preventDefault();
            addInput.focus();
            return;
        }

        // Leave text undo to text fields that have text in them.
        const isUndo = matches(event, "undo");
        if (!(isUndo || matches(event, "redo")) || belongsElsewhere(event.target)) return;
        event.preventDefault();
        if (isUndo) undo();
        else redo();
    }

    function onDragOver(i: number) {
        if (draggedTaskIndex == -1) return;
        // Move the dragged task to the new position
        if (draggedTaskIndex < i) {
            taskStore.tasks = [
                ...taskStore.tasks.slice(0, draggedTaskIndex),
                ...taskStore.tasks.slice(draggedTaskIndex + 1, i + 1),
                taskStore.tasks[draggedTaskIndex],
                ...taskStore.tasks.slice(i + 1),
            ];
        } else if (draggedTaskIndex > i) {
            taskStore.tasks = [
                ...taskStore.tasks.slice(0, i),
                taskStore.tasks[draggedTaskIndex],
                ...taskStore.tasks.slice(i, draggedTaskIndex),
                ...taskStore.tasks.slice(draggedTaskIndex + 1),
            ];
        }
        draggedTaskIndex = i;
    }
</script>

<svelte:window onkeydown={onWindowKeyDown} />

<div class="p-4 md:p-6 lg:p-8 space-y-4 bg-accent-300/20 border-accent-100/20 glass-morphism" class:cursor-grabbing={draggedTaskIndex != -1}>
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
        {#each taskStore.tasks as task, i (task.id)}
            {#if i === 0 || i === 1}
                <!-- Cards announce "current task" themselves; this is for the eye. -->
                <div aria-hidden="true" class="px-1 pt-1 text-xs font-semibold uppercase tracking-wider text-white/60">
                    {i === 0 ? "Now" : "Up next"}
                </div>
            {/if}
            <TaskCard
                bind:task={taskStore.tasks[i]}
                current={i === 0}
                dragged={draggedTaskIndex == i}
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
            placeholder="Add a task…  ({hint('newTask')})"
            aria-label="New task: first line is the name, further lines are notes"
            aria-keyshortcuts={ariaKeys("newTask", "newLine")}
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
