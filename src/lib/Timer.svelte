<script lang="ts">
    import { onMount } from "svelte";
    import { listen } from "@tauri-apps/api/event";
    import {
        isPermissionGranted,
        requestPermission,
    } from "@tauri-apps/plugin-notification";
    import Button from "./Button.svelte";
    import MaterialSymbolsSkipNextRounded from "~icons/material-symbols/skip-next-rounded";
    import MaterialSymbolsSettings from "~icons/material-symbols/settings";
    import MaterialSymbolsBarChartRounded from "~icons/material-symbols/bar-chart-rounded";
    import TextButton from "./TextButton.svelte";
    import SettingsDialog from "./SettingsDialog.svelte";
    import StatsDialog from "./StatsDialog.svelte";
    import ShortcutsDialog from "./ShortcutsDialog.svelte";
    import { settings } from "./appSettings.svelte";
    import {
        getTimer,
        phases,
        remainingMs,
        setPhase,
        skipPhase,
        toggleTimer,
        type TimerSnapshot,
    } from "./timer";

    let timer = $state<TimerSnapshot | null>(null);
    /** Redrawn a few times a second; the Rust side keeps the actual time. */
    let now = $state(Date.now());

    let settingsOpen = $state(false);
    const openSettings = () => (settingsOpen = true);
    let statsOpen = $state(false);
    let shortcutsOpen = $state(false);

    const formattedTime = $derived.by((): string => {
        if (!timer) return "--:--";
        const remaining = remainingMs(timer, now);
        const shownMs = settings.countdown ? remaining : timer.durationMs - remaining;
        // Count down in whole seconds that round up, so the display hits 00:00 when the phase ends.
        const totalSeconds = settings.countdown ? Math.ceil(shownMs / 1000) : Math.floor(shownMs / 1000);
        const minutes = Math.floor(totalSeconds / 60);
        const seconds = totalSeconds % 60;
        return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
    });

    const atStartOfPhase = $derived(!!timer && !timer.running && timer.remainingMs === timer.durationMs);

    const toggle = () => toggleTimer().catch(console.error);

    function onWindowKeyDown(event: KeyboardEvent) {
        // ? shows all shortcuts, unless typing or another dialog is open.
        if (event.key === "?" && !event.metaKey && !event.ctrlKey && !event.altKey) {
            const target = event.target;
            const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
            const inDialog = target instanceof Element && target.closest('[role="dialog"]');
            if (!typing && !inDialog) {
                event.preventDefault();
                shortcutsOpen = true;
            }
            return;
        }
        if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
        if (event.key === ",") {
            // Cmd+, (Ctrl+, elsewhere) opens settings, like most apps.
            event.preventDefault();
            openSettings();
        } else if (event.key.toLowerCase() === "i" && !settingsOpen) {
            // Cmd+I (Ctrl+I elsewhere) opens stats ("insights").
            event.preventDefault();
            statsOpen = true;
        } else if (event.key === "Enter" && !settingsOpen && !statsOpen) {
            // Cmd+Enter starts/pauses the timer from anywhere in the app,
            // without also submitting a focused form.
            event.preventDefault();
            toggle();
        }
    }

    onMount(() => {
        let unlisten: (() => void) | undefined;
        let destroyed = false;
        (async () => {
            const stop = await listen<TimerSnapshot>("timer-state", (event) => (timer = event.payload));
            if (destroyed) return stop();
            unlisten = stop;
            timer = await getTimer();
        })().catch(console.error);

        const redraw = setInterval(() => (now = Date.now()), 250);

        (async () => {
            if (!(await isPermissionGranted())) await requestPermission();
        })().catch(console.error);

        return () => {
            destroyed = true;
            unlisten?.();
            clearInterval(redraw);
        };
    });
</script>

<div class="panel py-4 md:py-5 lg:py-6 px-2 md:px-8 grid grid-cols-12">
    <div class="col-span-1"></div>
    <div class="col-span-10">
        <div class="flex justify-center space-x-1 md:space-x-4 mb-4">
            {#each phases as phase (phase.id)}
                {#if phase.id === timer?.phase}
                    <TextButton class="bg-gray-600/40"
                        ><b>{phase.name}</b></TextButton
                    >
                {:else}
                    <TextButton onclick={() => setPhase(phase.id).catch(console.error)}
                        >{phase.name}</TextButton
                    >
                {/if}
            {/each}
        </div>
        <h1 class="text-8xl leading-tight tabular-nums">{formattedTime}</h1>
        <div class="text-gray-100/60 pb-2">#{timer?.pomodoroNumber ?? 1}</div>

        <Button onclick={toggle} class="w-1/2" title="{timer?.running ? 'Pause' : 'Start'} (⌘↵)" aria-keyshortcuts="Meta+Enter"
            >{timer?.running ? "Pause" : atStartOfPhase ? "Start" : "Resume"}</Button
        >
    </div>
    <div class="col-span-1 flex flex-col justify-between items-end my-1">
        <TextButton onclick={openSettings} title="Settings (⌘,)" aria-label="Settings" aria-keyshortcuts="Meta+Comma">
            <MaterialSymbolsSettings
                class="text-lg opacity-60 hover:opacity-100 transition-all"
            />
        </TextButton>
        <TextButton onclick={() => (statsOpen = true)} title="Stats (⌘I)" aria-label="Stats" aria-keyshortcuts="Meta+I">
            <MaterialSymbolsBarChartRounded
                class="text-lg opacity-60 hover:opacity-100 transition-all"
            />
        </TextButton>
        <TextButton onclick={() => skipPhase().catch(console.error)} title="Skip to next phase" aria-label="Skip to next phase">
            <MaterialSymbolsSkipNextRounded
                class="text-lg opacity-60 hover:opacity-100 transition-all"
            />
        </TextButton>
    </div>
</div>

<svelte:window onkeydown={onWindowKeyDown} />

<SettingsDialog
    bind:open={settingsOpen}
    onshowshortcuts={() => {
        settingsOpen = false;
        shortcutsOpen = true;
    }}
/>
<ShortcutsDialog bind:open={shortcutsOpen} />
<StatsDialog bind:open={statsOpen} />
