<script lang="ts">
	// The patch: every port of one department, device by device, with what sits
	// on it and where it goes — the stagebox list for sound, the outputs for
	// video. Same rows as a device's details, filtered.
	import { FLOW_GROUPS, type FlowGroup } from '#lib/cabling.js';
	import { flowGroupLabel } from '#lib/cabling-issues.svelte.js';
	import { naturalCompare } from '#lib/sort.js';
	import PortTable from './port-table.svelte';
	import type { View } from './cabling-view.js';

	let { view, productionId }: { view: View; productionId: string } = $props();

	let group = $state<FlowGroup>('sound');
	let deviceFilter = $state('');
	const GROUPS = Object.keys(FLOW_GROUPS) as FlowGroup[];

	let devices = $derived.by(() => {
		const signals = new Set<string>(FLOW_GROUPS[group]);
		return view.data.devices
			.map((d) => ({ device: d, ports: d.ports.filter((p) => signals.has(p.signal)) }))
			.filter((x) => x.ports.length)
			.sort(
				(a, b) =>
					b.device.ports.length - a.device.ports.length ||
					naturalCompare(a.device.name, b.device.name)
			);
	});
	let shown = $derived(devices.filter((x) => !deviceFilter || x.device.id === deviceFilter));
</script>

<div class="space-y-4">
	<div class="flex flex-wrap items-center gap-2">
		{#each GROUPS as g (g)}
			<button
				type="button"
				class="rounded-full border px-3 py-1 text-sm {g === group
					? 'border-primary bg-primary text-primary-foreground'
					: 'hover:bg-muted'}"
				onclick={() => {
					group = g;
					deviceFilter = '';
				}}>{flowGroupLabel(g)}</button
			>
		{/each}
		<select
			class="ml-auto h-8 rounded-md border border-input bg-background px-2 text-sm"
			bind:value={deviceFilter}
		>
			<option value="">All devices</option>
			{#each devices as x (x.device.id)}
				<option value={x.device.id}>{x.device.name} ({x.ports.length})</option>
			{/each}
		</select>
	</div>

	{#each shown as x (x.device.id)}
		<section class="rounded-lg border p-4">
			<h3 class="mb-2 font-semibold">
				{x.device.name}
				<span class="text-sm font-normal text-muted-foreground"
					>{x.device.productName} · {view.areaName(x.device.areaId)}</span
				>
			</h3>
			<PortTable {view} device={x.device} {productionId} ports={x.ports} />
		</section>
	{:else}
		<p class="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
			No device in the plan has ports of this kind.
		</p>
	{/each}
</div>
