<script lang="ts">
	import { Dialog } from "bits-ui";
	import { listen } from "@tauri-apps/api/event";
	import MaterialSymbolsClose from "~icons/material-symbols/close";
	import { computeStats, formatDuration, getHistory, type HistoryEntry } from "./stats";

	let { open = $bindable(false) }: { open?: boolean } = $props();

	let history: HistoryEntry[] = $state([]);
	const stats = $derived(computeStats(history));
	const maxDay = $derived(Math.max(1, ...stats.week.map((d) => d.pomodoros)));
	let hovered: number | null = $state(null);

	// Reload whenever the dialog opens, and live while it's open.
	$effect(() => {
		if (!open) return;
		getHistory().then((h) => (history = h)).catch(console.error);
		const reload = () => getHistory().then((h) => (history = h)).catch(console.error);
		// Finished here, or arrived from another device.
		const unlisten = [listen("pomodoro-completed", reload), listen("history-changed", reload)];
		return () => {
			unlisten.forEach((u) => u.then((stop) => stop()));
		};
	});

	const weekday = (d: Date) => d.toLocaleDateString(undefined, { weekday: "short" });
	const longDate = (d: Date) => d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
	const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
</script>

<Dialog.Root bind:open>
	<Dialog.Portal>
		<Dialog.Overlay class="fixed inset-0 z-40 bg-black/30" />
		<Dialog.Content
			class="fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-[min(32rem,calc(100vw-2rem))] max-h-[calc(100vh-2rem)] overflow-y-auto p-6 space-y-6 text-left text-white glass-morphism bg-accent-400/40 border-accent-100/30 backdrop-blur-md"
		>
			<div class="flex items-center justify-between">
				<Dialog.Title class="text-xl">Stats</Dialog.Title>
				<Dialog.Close class="rounded-sm px-2" aria-label="Close stats">
					<MaterialSymbolsClose class="text-lg opacity-60 hover:opacity-100 transition-all" />
				</Dialog.Close>
			</div>

			<!-- Headline numbers -->
			<div class="grid grid-cols-2 gap-3">
				<div class="rounded-sm bg-black/20 p-3">
					<div class="text-sm text-white/70">Today</div>
					<div class="text-3xl tabular-nums">{stats.today.pomodoros}</div>
					<div class="text-sm text-white/70">
						{stats.today.pomodoros === 1 ? "pomodoro" : "pomodoros"} · {formatDuration(stats.today.focusMs)} focused
					</div>
				</div>
				<div class="rounded-sm bg-black/20 p-3">
					<div class="text-sm text-white/70">Last 7 days</div>
					<div class="text-3xl tabular-nums">{stats.weekPomodoros}</div>
					<div class="text-sm text-white/70">
						{stats.weekPomodoros === 1 ? "pomodoro" : "pomodoros"} · {formatDuration(stats.weekFocusMs)} focused
					</div>
				</div>
			</div>

			<!-- Pomodoros per day: one series, so one color and no legend; details on hover. -->
			<section class="space-y-2">
				<h3 class="font-semibold">Pomodoros per day</h3>
				<div class="relative">
					{#if hovered !== null}
						{@const day = stats.week[hovered]}
						<div
							role="tooltip"
							class="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-xs bg-accent-950/95 px-2 py-1 text-xs shadow-lg"
							style:left="{((hovered + 0.5) / 7) * 100}%"
						>
							<div class="font-semibold">{longDate(day.date)}</div>
							<div>{plural(day.pomodoros, "pomodoro")} · {formatDuration(day.focusMs)}</div>
						</div>
					{/if}
					<div class="grid h-32 grid-cols-7 gap-0.5 border-b border-white/30" aria-hidden="true">
						{#each stats.week as day, i (day.date.getTime())}
							<!-- svelte-ignore a11y_no_static_element_interactions -->
							<div
								class="flex h-full flex-col items-center justify-end"
								onmouseenter={() => (hovered = i)}
								onmouseleave={() => (hovered = null)}
							>
								{#if i === 6 && day.pomodoros > 0}
									<span class="mb-1 text-xs tabular-nums text-white/80">{day.pomodoros}</span>
								{/if}
								{#if day.pomodoros > 0}
									<div
										class="w-1/2 rounded-t-[4px] transition-opacity {hovered === null || hovered === i
											? 'bg-white/85'
											: 'bg-white/45'}"
										style:height="{(day.pomodoros / maxDay) * 100}%"
									></div>
								{/if}
							</div>
						{/each}
					</div>
					<div class="mt-1 grid grid-cols-7 gap-0.5 text-center text-xs text-white/60" aria-hidden="true">
						{#each stats.week as day, i (day.date.getTime())}
							<span class:font-semibold={i === 6} class:text-white={i === 6}>{i === 6 ? "Today" : weekday(day.date)}</span>
						{/each}
					</div>
					<table class="sr-only">
						<caption>Pomodoros per day, last 7 days</caption>
						<thead><tr><th>Day</th><th>Pomodoros</th><th>Focus time</th></tr></thead>
						<tbody>
							{#each stats.week as day (day.date.getTime())}
								<tr><td>{longDate(day.date)}</td><td>{day.pomodoros}</td><td>{formatDuration(day.focusMs)}</td></tr>
							{/each}
						</tbody>
					</table>
				</div>
			</section>

			<section class="space-y-2">
				<h3 class="font-semibold">Top tasks this week</h3>
				{#if stats.topTasks.length === 0}
					<p class="text-sm text-white/70">Finish a pomodoro to see it here.</p>
				{:else}
					<ul class="space-y-1">
						{#each stats.topTasks as task (task.name)}
							<li class="flex items-center justify-between gap-4 text-sm">
								<span class="truncate">{task.name}</span>
								<span class="shrink-0 tabular-nums text-white/70">
									{plural(task.pomodoros, "pomodoro")} · {formatDuration(task.focusMs)}
								</span>
							</li>
						{/each}
					</ul>
				{/if}
			</section>

			<p class="text-xs text-white/50">{plural(stats.allTimePomodoros, "pomodoro")} all time</p>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
