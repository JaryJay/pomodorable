<script lang="ts">
	import { Dialog } from "bits-ui";
	import MaterialSymbolsClose from "~icons/material-symbols/close";

	let { open = $bindable(false) }: { open?: boolean } = $props();

	const isMac = navigator.userAgent.includes("Mac");
	const mod = isMac ? "⌘" : "Ctrl";
	const alt = isMac ? "⌥" : "Alt";

	/** Each shortcut: alternative key combos (each a list of keys), and what it does. */
	const groups: { title: string; shortcuts: { keys: string[][]; action: string }[] }[] = [
		{
			title: "Anywhere",
			shortcuts: [
				{ keys: [[mod, "↵"]], action: "Start / pause the timer" },
				{ keys: [[mod, "N"], ["N"]], action: "Add a task (N when nothing is focused)" },
				{ keys: [[mod, "Z"]], action: "Undo" },
				{ keys: isMac ? [["⇧", "⌘", "Z"]] : [["Ctrl", "Shift", "Z"], ["Ctrl", "Y"]], action: "Redo" },
				{ keys: [[alt, "↑"], [alt, "↓"]], action: "Move the current task up / down" },
				{ keys: [[mod, ","]], action: "Settings" },
				{ keys: [[mod, "I"]], action: "Stats" },
				{ keys: [["?"]], action: "This list" },
			],
		},
		{
			title: "On a focused task",
			shortcuts: [
				{ keys: [["Space"]], action: "Complete it" },
				{ keys: [["↵"]], action: "Rename (↵ saves, Esc cancels)" },
				{ keys: [["⇧", "↵"]], action: "Notes (Esc closes)" },
				{ keys: [["+"], ["−"]], action: "Change the estimate" },
				{ keys: [["⌫"]], action: "Delete it" },
				{ keys: [["↑"], ["↓"]], action: "Previous / next task" },
				{ keys: [["Esc"]], action: "Go to “Add a task…”" },
			],
		},
		{
			title: "In “Add a task…”",
			shortcuts: [
				{ keys: [["↵"]], action: "Add the task" },
				{ keys: [["⇧", "↵"]], action: "New line (lines after the first become notes)" },
				{ keys: [["Esc"]], action: "Clear the text" },
				{ keys: [["↑"]], action: "Go to the last task (when empty)" },
			],
		},
	];
</script>

<Dialog.Root bind:open>
	<Dialog.Portal>
		<Dialog.Overlay class="fixed inset-0 z-40 bg-black/30" />
		<Dialog.Content
			class="fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-[min(32rem,calc(100vw-2rem))] max-h-[calc(100vh-2rem)] overflow-y-auto p-6 space-y-5 text-left text-white glass-morphism bg-indigo-400/40 border-indigo-100/30 backdrop-blur-md"
		>
			<div class="flex items-center justify-between">
				<Dialog.Title class="text-xl">Keyboard shortcuts</Dialog.Title>
				<Dialog.Close class="rounded-sm px-2" aria-label="Close keyboard shortcuts">
					<MaterialSymbolsClose class="text-lg opacity-60 hover:opacity-100 transition-all" />
				</Dialog.Close>
			</div>

			{#each groups as group (group.title)}
				<section class="space-y-2">
					<h3 class="font-semibold">{group.title}</h3>
					<dl class="space-y-1.5">
						{#each group.shortcuts as shortcut (shortcut.action)}
							<div class="flex items-center justify-between gap-4 text-sm">
								<dt class="text-white/80">{shortcut.action}</dt>
								<dd class="flex shrink-0 items-center gap-1.5">
									{#each shortcut.keys as combo, i (i)}
										{#if i > 0}<span class="text-xs text-white/50">or</span>{/if}
										<span class="flex gap-0.5">
											{#each combo as key, j (j)}
												<kbd class="min-w-6 rounded-xs border border-white/25 bg-black/25 px-1.5 py-0.5 text-center font-sans text-xs">{key}</kbd>
											{/each}
										</span>
									{/each}
								</dd>
							</div>
						{/each}
					</dl>
				</section>
			{/each}
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
