<script lang="ts">
	import { resolve } from '$app/paths';
	import { Button } from '#lib/components/ui/button/index.js';
	import { BackButton } from '#lib/components/ui/back-button/index.js';
	import { getCabling } from '#lib/remote/cabling.remote.js';
	import { buildView, type Focus } from './cabling-view.js';
	import DevicesTab from './devices-tab.svelte';
	import ConnectionsTab from './connections-tab.svelte';
	import PatchTab from './patch-tab.svelte';
	import DmxTab from './dmx-tab.svelte';
	import NetworkTab from './network-tab.svelte';
	import FlowTab from './flow-tab.svelte';
	import ChecksTab from './checks-tab.svelte';

	let { productionId }: { productionId: string } = $props();

	let data = $derived(await getCabling(productionId));
	let view = $derived(buildView(data, noAreaLabel()));
	function noAreaLabel() {
		return 'No area';
	}
	let errors = $derived(view.analysis.issues.filter((i) => i.level === 'error').length);
	let warnings = $derived(view.analysis.issues.filter((i) => i.level === 'warn').length);

	type Tab = 'devices' | 'connections' | 'patch' | 'dmx' | 'network' | 'flow' | 'checks';
	let tab = $state<Tab>('devices');
	let focus = $state<Focus>(null);

	function tabs(): { id: Tab; label: string }[] {
		return [
			{ id: 'devices', label: 'Devices' },
			{ id: 'connections', label: 'Cables' },
			{ id: 'patch', label: 'Patch' },
			{ id: 'dmx', label: 'DMX' },
			{ id: 'network', label: 'Network' },
			{ id: 'flow', label: 'Signal flow' },
			{ id: 'checks', label: 'Checks' }
		];
	}

	function show(target: Focus) {
		if (!target) return;
		focus = target;
		tab =
			target.kind === 'connection' ? 'connections' : target.kind === 'universe' ? 'dmx' : 'devices';
	}

	function openPrint() {
		window.open(resolve(`productions/${productionId}/cabling/print`), '_blank');
	}
</script>

<div class="space-y-6">
	<div class="flex flex-wrap items-start justify-between gap-4">
		<div class="min-w-0">
			<h1 class="text-3xl font-bold tracking-tight">Cabling</h1>
			<p class="text-muted-foreground">
				{data.production.name} · {data.devices.length} devices · {data.connections.length} cables
			</p>
		</div>
		<div class="flex flex-wrap gap-2">
			<BackButton
				fallback={resolve(`productions/${productionId}`)}
				scope={resolve(`productions/${productionId}/cabling`)}
			/>
			<Button icon="print" variant="secondary" onclick={openPrint}>Print</Button>
		</div>
	</div>

	{#if !data.canEdit}
		<p class="rounded-lg border px-4 py-3 text-sm text-muted-foreground">
			{#if data.production.cancelled}
				This production has been cancelled; its cabling plan can be read but not changed.
			{:else}
				You can read this plan. Changing it takes a member of the production's organization or a
				place on its crew.
			{/if}
		</p>
	{/if}

	<nav class="flex flex-wrap gap-1 border-b" aria-label="Cabling">
		{#each tabs() as t (t.id)}
			<button
				type="button"
				class="-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors {tab === t.id
					? 'border-primary text-foreground'
					: 'border-transparent text-muted-foreground hover:text-foreground'}"
				aria-current={tab === t.id ? 'page' : undefined}
				onclick={() => {
					tab = t.id;
					focus = null;
				}}
			>
				{t.label}
				{#if t.id === 'checks' && (errors || warnings)}
					<span
						class="ml-1 rounded-full px-1.5 py-0.5 text-xs {errors
							? 'bg-destructive/15 text-destructive'
							: 'bg-amber-500/15 text-amber-700 dark:text-amber-400'}">{errors || warnings}</span
					>
				{/if}
			</button>
		{/each}
	</nav>

	{#if tab === 'devices'}
		<DevicesTab {view} {productionId} {focus} />
	{:else if tab === 'connections'}
		<ConnectionsTab {view} {productionId} {focus} />
	{:else if tab === 'patch'}
		<PatchTab {view} {productionId} />
	{:else if tab === 'dmx'}
		<DmxTab {view} {productionId} {focus} onshow={show} />
	{:else if tab === 'network'}
		<NetworkTab {view} />
	{:else if tab === 'flow'}
		<FlowTab {view} />
	{:else}
		<ChecksTab {view} onshow={show} />
	{/if}
</div>
