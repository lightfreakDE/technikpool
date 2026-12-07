<script lang="ts">
	import { page } from '$app/state';
	import { ContentSkeleton } from '#lib/components/ui/skeleton/index.js';
	import CablingPlanner from './cabling-planner.svelte';

	const productionId = $derived(page.params.id as string);
</script>

<!--
  The plan is one `await` away and is the whole page, so it lives next door,
  inside a boundary keyed on the production. See CLAUDE.md, "Loading states".
-->
{#key productionId}
	<svelte:boundary>
		<CablingPlanner {productionId} />

		{#snippet pending()}
			<ContentSkeleton shape="table" count={10} />
		{/snippet}
	</svelte:boundary>
{/key}
