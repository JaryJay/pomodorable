<script lang="ts">
    import { invoke } from "@tauri-apps/api/core";
    import { onMount } from "svelte";
    import Button from "./Button.svelte";
    import CreateTaskForm from "./CreateTaskForm.svelte";
    import TaskCard from "./TaskCard.svelte";
    import type { Task } from "./tasks";
    import { completedPomodoroCount } from "./store";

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
    }

    onMount(() => {
        loadUserSettings();
        return completedPomodoroCount.subscribe(() => {
            if (currentTask) currentTask.completedPomodoros++;
        });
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
        <div><button>.</button></div>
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
