<script lang="ts">
    import { onMount } from "svelte";
    import TaskList from "./TaskList.svelte";
    import Timer from "./Timer.svelte";
    import {
        isRegistered,
        register,
        unregister,
    } from "@tauri-apps/plugin-global-shortcut";

    const SHORTCUT = "CommandOrControl+Alt+Shift+P";

    onMount(() => {
        (async () => {
            if (await isRegistered(SHORTCUT)) await unregister(SHORTCUT);
            await register(SHORTCUT, (event) => {
                if (event.state === "Pressed") console.log("Shortcut triggered");
            });
            console.log("Registered shortcut.");
        })().catch(console.error);

        return () => {
            unregister(SHORTCUT).catch(console.error);
        };
    });
</script>

<div
    class="lg:space-y-8 md:space-y-6 space-y-4 lg:p-8 md:p-6 p-0 transition-all"
>
    <Timer />
    <TaskList />
</div>
