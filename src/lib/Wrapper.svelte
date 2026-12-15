<script lang="ts">
    import TaskList from "./TaskList.svelte";
    import Timer from "./Timer.svelte";
    import TitleBar from "./TitleBar.svelte";
    import { isMac } from "./platform";
    import { titleBar } from "./titleBarBehavior";
</script>

{#if isMac}
    <!-- The traffic lights float over the app (titleBarStyle "Overlay"), so this
         invisible strip stands in for the title bar: it drags the window and
         double-clicking it zooms. -->
    <div
        data-tauri-drag-region
        {@attach titleBar}
        class="pointer-events-auto fixed inset-x-0 top-0 z-[60] h-8"
    ></div>
{:else}
    <TitleBar />
{/if}

<!-- Clear the bar above; content scrolls beneath it. -->
<div
    class="lg:space-y-8 md:space-y-6 space-y-4 lg:p-8 md:p-6 p-0 pt-8 md:pt-8 lg:pt-10 transition-all"
>
    <Timer />
    <TaskList />
</div>
