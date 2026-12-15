<script lang="ts">
	import type { Task } from "./tasks";
	import Button from "./Button.svelte";
	import MaterialSymbolsDragIndicator from "~icons/material-symbols/drag-indicator";
	import MaterialSymbolsCheckCircleRounded from "~icons/material-symbols/check-circle-rounded";
	import MaterialSymbolsMoreVert from "~icons/material-symbols/more-vert";
	import MaterialSymbolsEventOutline from "~icons/material-symbols/event-outline";
	import TextButton from "./TextButton.svelte";
	import EstimateInput from "./EstimateInput.svelte";

	let {
		task = $bindable(),
		selected,
		opened = false,
		dragged = false,
		onopen,
		onclose,
		oncomplete,
		ondelete,
		ondragstart,
		ondragend,
		ondragover,
	}: {
		task: Task;
		selected: boolean;
		opened?: boolean;
		dragged?: boolean;
		onopen?: () => void;
		onclose?: () => void;
		oncomplete?: () => void;
		ondelete?: () => void;
		ondragstart?: (event: DragEvent) => void;
		ondragend?: (event: DragEvent) => void;
		ondragover?: (event: DragEvent) => void;
	} = $props();

	const copyTask = (t: Task): Task => JSON.parse(JSON.stringify(t));

	// svelte-ignore state_referenced_locally
	let editTaskCopy: Task = $state(copyTask(task));

	let nameInput: HTMLInputElement | undefined = $state();
	let card: HTMLDivElement;

	function onDragStart(event: DragEvent) {
		const rect = card.getBoundingClientRect();
		const dx = event.clientX - rect.x;
		const dy = event.clientY - rect.y;
		event.dataTransfer?.setDragImage(card, dx, dy);

		ondragstart?.(event);
	}

	function onDragOver(event: DragEvent) {
		event.preventDefault();
		ondragover?.(event);
	}

	function onOpen() {
		onopen?.();
		setTimeout(() => nameInput?.focus());
	}

	function onKeyDown(event: KeyboardEvent) {
		if (event.key == "Enter") {
			onSave();
		} else if (event.key == "Escape") {
			onCancel();
		}
	}

	function onComplete() {
		task.done = !task.done;
		oncomplete?.();
	}

	function onCancel() {
		onclose?.();
		editTaskCopy = copyTask(task);
	}

	function onSave() {
		onclose?.();
		task = editTaskCopy;
		editTaskCopy = copyTask(task);
	}
</script>

<div
	bind:this={card}
	class="transition-all glass-morphism"
	class:opacity-30={dragged}
	ondragover={onDragOver}
	role="banner"
>
	{#if opened}
		<div class="flex flex-col space-y-2 items-start">
			<div class="w-full flex flex-col items-start p-4 space-y-2">
				<input
					bind:value={editTaskCopy.name}
					bind:this={nameInput}
					onkeydown={onKeyDown}
					placeholder="Task name"
					class="w-full p-4 bg-transparent placeholder:text-white/25 border-none outline-hidden text-lg"
				/>
				<EstimateInput bind:value={editTaskCopy.estimatedPomodoros} onkeydown={onKeyDown} />
			</div>
			<div
				class="w-full space-x-2 bg-indigo-600/20 p-4 flex justify-between"
			>
				<TextButton
					onclick={ondelete}
					class="text-white/70 hover:text-white"
					>Delete</TextButton
				>
				<div class="space-x-2">
					<TextButton
						onclick={onCancel}
						class="text-white/70 hover:text-white"
						>Cancel</TextButton
					>
					<Button onclick={onSave}>Save</Button>
				</div>
			</div>
		</div>
	{:else}
		<div
			class:border-black={selected}
			class:border-l-8={selected}
			class="flex p-4 pl-1 space-x-2 justify-between bg-indigo-300/40 rounded-md bg-clip-padding backdrop-blur-[2px] border-indigo-200/40 shadow-lg"
		>
			<div class="flex space-x-2 grow">
				<div
					class="cursor-move h-full"
					draggable="true"
					role="img"
					ondragstart={onDragStart}
					ondragend={(event) => ondragend?.(event)}
				>
					<MaterialSymbolsDragIndicator
						class="text-lg opacity-80 hover:opacity-100 transition-all"
					/>
				</div>

				<button onclick={onComplete}>
					<MaterialSymbolsCheckCircleRounded
						class="text-6 hover:scale-120 transition-all {task.done
							? 'text-white hover:text-white/95'
							: 'text-white/25 hover:text-white/50'}"
					/>
				</button>

				<button class="w-full text-left cursor-text" onclick={onOpen}>
					<p class="flex items-center gap-1.5">
						<span>{task.name}</span>
						{#if task.calendarEventId}
							<span title="Synced with Google Calendar" class="inline-flex shrink-0">
								<MaterialSymbolsEventOutline
									class="text-base text-white/60"
									aria-label="Synced with Google Calendar"
								/>
							</span>
						{/if}
					</p>
				</button>
			</div>
			<div class="flex space-x-2 align-middle">
				<p
					title={task.estimatedPomodoros
						? `${task.completedPomodoros} of ${task.estimatedPomodoros} estimated pomodoros done`
						: `${task.completedPomodoros} pomodoros done`}
				>
					{#if task.estimatedPomodoros}
						{task.completedPomodoros} / {task.estimatedPomodoros}
					{:else}
						{task.completedPomodoros} 🍅
					{/if}
				</p>
				<button
					onclick={onOpen}
					class="hover:bg-indigo-300/40 rounded-full transition-all"
				>
					<MaterialSymbolsMoreVert class="text-6" />
				</button>
			</div>
		</div>
	{/if}
</div>
