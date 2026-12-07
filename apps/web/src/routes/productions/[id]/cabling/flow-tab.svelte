<script lang="ts">
	import { FLOW_GROUPS, SIGNAL_COLORS, type FlowGroup } from '#lib/cabling.js';
	import { flowGroupLabel } from '#lib/cabling-issues.svelte.js';
	import { portSignalLabel } from '#lib/port-signals.svelte.js';
	import { flowLayout } from '#lib/cabling.js';
	import FlowDiagram from './flow-diagram.svelte';
	import type { View } from './cabling-view.js';

	let { view }: { view: View } = $props();

	const GROUPS = Object.keys(FLOW_GROUPS) as FlowGroup[];
	let group = $state<FlowGroup>('sound');
	let empty = $derived(!flowLayout(view.plan, group, () => ''));
</script>

<div class="space-y-4">
	<p class="text-sm text-muted-foreground">
		Drawn from the cables: sources on the left, targets on the right. Only ports with a cable are
		shown.
	</p>
	<div class="flex flex-wrap items-center gap-2">
		{#each GROUPS as g (g)}
			<button
				type="button"
				class="rounded-full border px-3 py-1 text-sm {g === group
					? 'border-primary bg-primary text-primary-foreground'
					: 'hover:bg-muted'}"
				onclick={() => (group = g)}>{flowGroupLabel(g)}</button
			>
		{/each}
		<span class="ml-auto flex flex-wrap gap-3 text-xs text-muted-foreground">
			{#each FLOW_GROUPS[group] as s (s)}
				<span class="flex items-center gap-1"
					><span class="size-2 rounded-full" style="background:{SIGNAL_COLORS[s]}"
					></span>{portSignalLabel(s)}</span
				>
			{/each}
		</span>
	</div>
	{#if empty}
		<p class="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
			No cables of this kind in the plan.
		</p>
	{:else}
		<div class="overflow-auto rounded-lg border bg-background p-2">
			<FlowDiagram {view} {group} />
		</div>
	{/if}
</div>
