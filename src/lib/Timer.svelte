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
    import { ariaKeys, hint, matches } from "./shortcuts";
    import { settings } from "./appSettings.svelte";
    import {
        getTimer,
        phases,
        formatClock,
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

    const remaining = $derived(timer ? remainingMs(timer, now) : 0);
    /** Past the end of a pomodoro, with overtime on. */
    const inOvertime = $derived(!!timer && timer.phase === "pomodoro" && remaining < 0);

    const formattedTime = $derived.by((): string => {
        if (!timer) return "--:--";
        // Counting up shows time spent, which simply carries on past the length in overtime.
        if (!settings.countdown) return formatClock(Math.floor((timer.durationMs - remaining) / 1000));
        // Overtime counts up from the end; otherwise count down in whole seconds that
        // round up, so the display hits 00:00 when the phase ends.
        if (inOvertime) return "+" + formatClock(Math.floor(-remaining / 1000));
        return formatClock(Math.ceil(remaining / 1000));
    });

    const atStartOfPhase = $derived(!!timer && !timer.running && timer.remainingMs === timer.durationMs);

    const toggle = () => toggleTimer().catch(console.error);

    function onWindowKeyDown(event: KeyboardEvent) {
        const target = event.target;
        if (matches(event, "help")) {
            // Not while typing or in another dialog.
            const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
            const inDialog = target instanceof Element && target.closest('[role="dialog"]');
            if (typing || inDialog) return;
            event.preventDefault();
            shortcutsOpen = true;
        } else if (matches(event, "settings")) {
            event.preventDefault();
            openSettings();
        } else if (matches(event, "stats") && !settingsOpen) {
            event.preventDefault();
            statsOpen = true;
        } else if (matches(event, "toggleTimer") && !settingsOpen && !statsOpen) {
            // preventDefault keeps it from also submitting a focused form.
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
        <h1 class="text-8xl leading-tight tabular-nums transition-colors {inOvertime ? 'text-amber-200' : ''}">
            {formattedTime}
        </h1>
        <div class="text-gray-100/60 pb-2">
            #{timer?.pomodoroNumber ?? 1}{#if inOvertime}<span class="text-amber-200/80"> · overtime</span>{/if}
        </div>

        <div class="flex justify-center gap-2">
            <Button onclick={toggle} class="w-1/2" title="{timer?.running ? 'Pause' : 'Start'} ({hint('toggleTimer')})" aria-keyshortcuts={ariaKeys('toggleTimer')}
                >{timer?.running ? "Pause" : atStartOfPhase ? "Start" : "Resume"}</Button
            >
            {#if inOvertime}
                <!-- Ends the pomodoro, crediting the overtime, and starts the break. -->
                <Button onclick={() => skipPhase().catch(console.error)} class="w-1/3">Take break</Button>
            {/if}
        </div>
    </div>
    <div class="col-span-1 flex flex-col justify-between items-end my-1">
        <TextButton onclick={openSettings} title="Settings ({hint('settings')})" aria-label="Settings" aria-keyshortcuts={ariaKeys('settings')}>
            <MaterialSymbolsSettings
                class="text-lg opacity-60 hover:opacity-100 transition-all"
            />
        </TextButton>
        <TextButton onclick={() => (statsOpen = true)} title="Stats ({hint('stats')})" aria-label="Stats" aria-keyshortcuts={ariaKeys('stats')}>
            <MaterialSymbolsBarChartRounded
                class="text-lg opacity-60 hover:opacity-100 transition-all"
            />
        </TextButton>
        <TextButton
            onclick={() => skipPhase().catch(console.error)}
            title={inOvertime ? "Take break" : "Skip to next phase"}
            aria-label={inOvertime ? "Take break" : "Skip to next phase"}
        >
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
