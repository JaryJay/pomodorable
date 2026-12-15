<script lang="ts">
    import TaskList from "./TaskList.svelte";
    import Timer from "./Timer.svelte";
    import TitleBar from "./TitleBar.svelte";
    import { isMac } from "./platform";
</script>

{#if !isMac}
    <TitleBar />
{/if}

<!-- Clear the bar above; content scrolls beneath it. -->
<div
    class="lg:space-y-8 md:space-y-6 space-y-4 lg:p-8 md:p-6 p-0 {isMac ? '' : 'pt-8 md:pt-8 lg:pt-10'} transition-all"
>
    <Timer />
    <TaskList />
</div>
