<script lang="ts">
    import { invoke } from "@tauri-apps/api/core";
    import { listen } from "@tauri-apps/api/event";
    import { onMount } from "svelte";
    import Button from "./Button.svelte";
    import CreateTaskForm from "./CreateTaskForm.svelte";
    import TaskCard from "./TaskCard.svelte";
    import type { CalendarChange, Task } from "./tasks";
    import { completedPomodoroCount } from "./store";
    import { settings } from "./appSettings.svelte";

    let currentTask: Task | null = $state(null);
    let openedTask: Task | null = $state(null);
    let draggedTaskIndex: number = $state(-1);
    let tasks: Task[] = $state([]);
    let expandNewTaskForm = $state(false);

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
                    if (openedTask === task) openedTask = null;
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
            if (currentTask) currentTask.completedPomodoros++;
        });
        return () => {
            destroyed = true;
            unlisten?.();
            unsubscribe();
        };
    });

    function addTask(task: Task) {
        tasks.push(task);
        if (tasks.length == 1) {
            currentTask = tasks[0];
        }
        save();
    }

    function deleteTaskCard(index: number) {
        tasks = tasks.filter((_, i) => i !== index);
        save();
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

<div class="p-4 md:p-6 lg:p-8 space-y-4 bg-indigo-300/20 border-indigo-100/20 glass-morphism" class:cursor-grabbing={draggedTaskIndex != -1}>
    <div class="flex justify-between w-full">
        <h2 class="text-lg">Task List</h2>
    </div>
    <div
        class="space-y-4"
        role="list"
        ondragover={(event) => event.preventDefault()}
        ondragenter={(event) => event.preventDefault()}
    >
        {#each tasks as task, i (task.id)}
            <TaskCard
                bind:task={tasks[i]}
                selected={task == currentTask}
                opened={openedTask == task}
                dragged={draggedTaskIndex == i}
                ondelete={() => deleteTaskCard(i)}
                oncomplete={save}
                onopen={() => (openedTask = task)}
                onclose={() => (openedTask = null)}
                ondragstart={() => {
                    draggedTaskIndex = i;
                    openedTask = null;
                }}
                ondragend={() => {
                    draggedTaskIndex = -1;
                    save();
                }}
                ondragover={() => onDragOver(i)}
            />
        {/each}
        <CreateTaskForm
            oncreate={addTask}
            bind:expanded={expandNewTaskForm}
        />
        {#if !expandNewTaskForm}
            <Button
                onclick={(event) => {
                    event.stopPropagation();
                    expandNewTaskForm = true;
                }}
                class="w-full items-center"
            >
                Add Task
            </Button>
        {/if}
    </div>
</div>
