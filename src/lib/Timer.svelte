<script lang="ts">
    import { onMount } from "svelte";
    import {
        isPermissionGranted,
        requestPermission,
        sendNotification,
    } from "@tauri-apps/plugin-notification";
    import Button from "./Button.svelte";
    import MaterialSymbolsSkipNextRounded from "~icons/material-symbols/skip-next-rounded";
    import MaterialSymbolsSettings from "~icons/material-symbols/settings";
    import { LONG_BREAK, POMODORO, SHORT_BREAK, phaseSeconds, states } from "./timer";
    import TextButton from "./TextButton.svelte";
    import SettingsDialog from "./SettingsDialog.svelte";
    import { completedPomodoroCount } from "./store";
    import { settings } from "./appSettings.svelte";

    let on = $state(false);
    let intervalID = 0;
    let time = $state(0);
    let currentState = $state(0);
    let pomodoroNumber = $state(1);

    function updateTime() {
        time++;
        if (time >= phaseSeconds(currentState)) {
            moveToNextState();
        }
    }

    function moveToNextState() {
        if (currentState == POMODORO) {
            completedPomodoroCount.update((c) => c + 1);

            if (pomodoroNumber % 4 != 0) {
                sendNotification({
                    title: "Time's up!",
                    body: "Time to take a short break.",
                    sound: "IM",
                });
                currentState = SHORT_BREAK;
            } else {
                sendNotification({
                    title: "Time's up!",
                    body: "Time to take a long break.",
                    sound: "IM",
                });
                currentState = LONG_BREAK;
            }
        } else {
            sendNotification({
                title: "Break's over!",
                body: "Time to start your pomodoro.",
                sound: "Reminder",
            });
            currentState = POMODORO;
            pomodoroNumber++;
        }
        time = 0;

        const autoStart =
            settings.autoStartNext === "always" ||
            (settings.autoStartNext === "breaks" && currentState !== POMODORO);
        if (!autoStart) pause();
    }

    function setState(newState: number) {
        currentState = newState;
        time = 0;
    }

    const formattedTime = $derived.by((): string => {
        const displayTime = settings.countdown
            ? Math.max(0, phaseSeconds(currentState) - time)
            : time;
        const seconds = displayTime % 60;
        const minutes = (displayTime - seconds) / 60;
        let result: string = (minutes < 10 ? "0" : "") + minutes;
        result += (seconds < 10 ? ":0" : ":") + seconds;
        return result;
    });

    function start() {
        if (on) return;
        on = true;
        intervalID = setInterval(updateTime, 1000);
    }

    function pause() {
        on = false;
        clearInterval(intervalID);
    }

    onMount(() => {
        if (settings.startOnLaunch) start();
        return () => clearInterval(intervalID);
    });

    onMount(async () => {
        let permissionGranted = await isPermissionGranted();

        if (!permissionGranted) {
            const permission = await requestPermission();
            permissionGranted = permission === "granted";
        }
    });

    const toggleTimer = () => (on ? pause() : start());

    let settingsOpen = $state(false);
    const openSettings = () => (settingsOpen = true);

    function onWindowKeyDown(event: KeyboardEvent) {
        if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
        if (event.key === ",") {
            // Cmd+, (Ctrl+, elsewhere) opens settings, like most apps.
            event.preventDefault();
            openSettings();
        } else if (event.key === "Enter" && !settingsOpen) {
            // Cmd+Enter starts/pauses the timer from anywhere in the app,
            // without also submitting a focused form.
            event.preventDefault();
            toggleTimer();
        }
    }
</script>

<div class="panel py-4 md:py-5 lg:py-6 px-2 md:px-8 grid grid-cols-12">
    <div class="col-span-1"></div>
    <div class="col-span-10">
        <div class="flex justify-center space-x-1 md:space-x-4 mb-4">
            {#each states as state, i (state.name)}
                {#if i == currentState}
                    <TextButton class="bg-gray-600/40"
                        ><b>{state.name}</b></TextButton
                    >
                {:else}
                    <TextButton onclick={() => setState(i)}
                        >{state.name}</TextButton
                    >
                {/if}
            {/each}
        </div>
        <h1 class="text-8xl leading-tight">{formattedTime}</h1>
        <div class="text-gray-100/60 pb-2">#{pomodoroNumber}</div>

        <Button onclick={toggleTimer} class="w-1/2" title="{on ? 'Pause' : 'Start'} (⌘↵)" aria-keyshortcuts="Meta+Enter"
            >{on ? "Pause" : time === 0 ? "Start" : "Resume"}</Button
        >
    </div>
    <div class="col-span-1 flex flex-col justify-between items-end my-1">
        <TextButton onclick={openSettings} title="Settings (⌘,)" aria-label="Settings" aria-keyshortcuts="Meta+Comma">
            <MaterialSymbolsSettings
                class="text-lg opacity-60 hover:opacity-100 transition-all"
            />
        </TextButton>
        <TextButton onclick={moveToNextState}>
            <MaterialSymbolsSkipNextRounded
                class="text-lg opacity-60 hover:opacity-100 transition-all"
            />
        </TextButton>
    </div>
</div>

<svelte:window onkeydown={onWindowKeyDown} />

<SettingsDialog bind:open={settingsOpen} />
