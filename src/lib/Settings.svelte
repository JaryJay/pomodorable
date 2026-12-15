<script lang="ts">
	let saveLocation = $state("");
</script>

<div class="">
	<form onsubmit={(event) => event.preventDefault()}>
		<input bind:value={saveLocation} />
	</form>
</div>
