<script lang="ts">
  import { onMount } from "svelte";
  import Wrapper from "./lib/Wrapper.svelte";
  import { watchRewards } from "./lib/rewards.svelte";

  onMount(() => watchRewards());
</script>

<main>
  <Wrapper />
</main>
