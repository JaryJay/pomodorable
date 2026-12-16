<script lang="ts">
  import { onMount } from "svelte";
  import Wrapper from "./lib/Wrapper.svelte";
  import { watchRewards } from "./lib/rewards.svelte";
  import { startSync } from "./lib/sync/engine.svelte";

  onMount(() => {
    const stops = [watchRewards(), startSync()];
    return () => stops.forEach((stop) => stop());
  });
</script>

<main>
  <Wrapper />
</main>
