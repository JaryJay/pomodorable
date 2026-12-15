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
    import ShopDialog from "./ShopDialog.svelte";
    import XpBar from "./XpBar.svelte";
    import { xpFor } from "./rewards.svelte";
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
        type PomodoroCompleted,
        type TimerSnapshot,
    } from "./timer";

    let timer = $state<TimerSnapshot | null>(null);
    /** Redrawn a few times a second; the Rust side keeps the actual time. */
    let now = $state(Date.now());

    let settingsOpen = $state(false);
    const openSettings = () => (settingsOpen = true);
    let statsOpen = $state(false);
    let shortcutsOpen = $state(false);
    let shopOpen = $state(false);
    /** XP from the pomodoro that just finished, shown briefly beside the bar. */
    let gainedXp = $state<number | null>(null);
    let gainedTimeout: ReturnType<typeof setTimeout> | undefined;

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
        } else if (matches(event, "shop") && !settingsOpen && !statsOpen) {
            event.preventDefault();
            shopOpen = true;
        } else if (matches(event, "toggleTimer") && !settingsOpen && !statsOpen && !shopOpen) {
            // preventDefault keeps it from also submitting a focused form.
            event.preventDefault();
            toggle();
        }
    }

    onMount(() => {
        let unlisten: (() => void) | undefined;
        let destroyed = false;
        (async () => {
            const stop = await listen<TimerSnapshot>("timer-state", (event) => {
                // Read the clock now too, or the first frame uses a time from before the change.
                now = Date.now();
                timer = event.payload;
            });
            if (destroyed) return stop();
            unlisten = stop;
            timer = await getTimer();
        })().catch(console.error);

        const stopCompleted = listen<PomodoroCompleted>("pomodoro-completed", (event) => {
            gainedXp = xpFor(event.payload.durationMs);
            clearTimeout(gainedTimeout);
            gainedTimeout = setTimeout(() => (gainedXp = null), 4000);
        });

        const redraw = setInterval(() => (now = Date.now()), 250);

        (async () => {
            if (!(await isPermissionGranted())) await requestPermission();
        })().catch(console.error);

        return () => {
            destroyed = true;
            unlisten?.();
            stopCompleted.then((stop) => stop()).catch(console.error);
            clearTimeout(gainedTimeout);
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
            #{timer?.pomodoroNumber ?? 1}{#if inOvertime}<span class="text-amber-200/80">{" · overtime"}</span>{/if}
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

        <!-- Level and XP; opens the shop. -->
        <button
            onclick={() => (shopOpen = true)}
            class="relative mx-auto mt-4 block w-2/3 rounded-xs px-2 py-1 hover:bg-white/10 transition-all"
            title="Shop ({hint('shop')})"
            aria-keyshortcuts={ariaKeys('shop')}
        >
            <XpBar />
            {#if gainedXp !== null}
                <span class="xp-gain absolute -top-4 right-2 text-sm font-semibold text-amber-200">+{gainedXp} XP</span>
            {/if}
        </button>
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
<ShopDialog bind:open={shopOpen} />

<style>
    .xp-gain {
        animation: rise 4s ease-out forwards;
    }
    @keyframes rise {
        0% { opacity: 0; transform: translateY(6px); }
        10%, 75% { opacity: 1; transform: translateY(0); }
        100% { opacity: 0; transform: translateY(-4px); }
    }
</style>
