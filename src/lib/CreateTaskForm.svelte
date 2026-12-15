<script lang="ts">
	import { onMount } from "svelte";
	import type { Task } from "./tasks";
	import Button from "./Button.svelte";

	let {
		expanded = $bindable(false),
		oncreate,
	}: {
		expanded?: boolean;
		oncreate?: (task: Task) => void;
	} = $props();

	let nameInput: HTMLInputElement;
	let container: HTMLDivElement;

	const generateNewTask = (): Task => ({
		id: Date.now(),
		name: "",
		description: "",
		completedPomodoros: 0,
		estimatedPomodoros: 1,
		done: false,
	});
	let newTask: Task = $state(generateNewTask());

	function handleCreate() {
		if (!newTask.estimatedPomodoros) newTask.estimatedPomodoros = 0;
		oncreate?.($state.snapshot(newTask));
		newTask = generateNewTask();
		nameInput.focus();
	}

	function handleMousePressOutside(event: MouseEvent) {
		if (expanded && container && !event.composedPath().includes(container)) {
			expanded = false;
		}
	}
	function onKeyDown(event: KeyboardEvent) {
		if (event.key == "Enter") {
			handleCreate();
		}
	}
	onMount(() => {
		document.addEventListener("mousedown", handleMousePressOutside);
		return () => document.removeEventListener("mousedown", handleMousePressOutside);
	});
</script>

<div
	class="{!expanded
		? 'max-h-0 overflow-clip'
		: 'max-h-96'} transition-all flex flex-col space-y-2 items-start bg-indigo-300/20 border-indigo-200/20 glass-morphism"
	bind:this={container}
>
	<div class="w-full flex flex-col items-start p-4 space-y-2">
		<input
			bind:value={newTask.name}
			bind:this={nameInput}
			onkeydown={onKeyDown}
			placeholder="Task name"
			class="w-full p-4 bg-transparent placeholder:text-white/25 border-none outline-hidden text-lg"
		/>
		<div>Est Pomodoros</div>
		<div class="flex max-h-12 space-x-2">
			<input
				bind:value={newTask.estimatedPomodoros}
				onkeydown={onKeyDown}
				type="number"
				required
				class="p-4 w-24 bg-indigo-200/10 border-none active:border-none glass-morphism-basic"
			/>
			<button onclick={() => newTask.estimatedPomodoros++} tabindex="-1"
				>+</button
			>
			<button
				onclick={() =>
					(newTask.estimatedPomodoros = Math.max(
						0,
						newTask.estimatedPomodoros - 1,
					))}
				tabindex="-1">-</button
			>
		</div>
	</div>
	<div
		class="w-full space-x-2 bg-indigo-600/20 p-4 flex justify-end"
	>
		<Button onclick={handleCreate}>Save</Button>
	</div>
</div>
