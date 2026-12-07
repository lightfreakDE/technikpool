<script lang="ts">
	// One device's ports: what sits on each, what it is cabled to, and for a
	// DMX output the universe it sends. Used in the device list and the patch.
	import { toast } from 'svelte-sonner';
	import { getErrorMessage } from '#lib/utils.js';
	import { SIGNAL_COLORS, formatMeters, type PlanPort } from '#lib/cabling.js';
	import { portSignalLabel } from '#lib/port-signals.svelte.js';
	import { portDirLabel } from '#lib/cabling-issues.svelte.js';
	import {
		deleteCablingConnections,
		setCablingPortLabel,
		setCablingPortUniverse
	} from '#lib/remote/cabling.remote.js';
	import PortPicker from './port-picker.svelte';
	import {
		candidatesFor,
		connect,
		endText,
		otherEnd,
		type CablingDeviceView,
		type View
	} from './cabling-view.js';

	let {
		view,
		device,
		productionId,
		ports = device.ports
	}: {
		view: View;
		device: CablingDeviceView;
		productionId: string;
		ports?: PlanPort[];
	} = $props();

	let canEdit = $derived(view.data.canEdit);
	let picking = $state<string | null>(null);
	let busy = $state(false);

	async function run(p: Promise<unknown>) {
		busy = true;
		try {
			await p;
		} catch (err) {
			toast.error(getErrorMessage(err));
		} finally {
			busy = false;
		}
	}

	function saveLabel(port: string, value: string) {
		if ((device.portLabels[port] ?? '') === value.trim()) return;
		run(setCablingPortLabel({ id: device.id, port, label: value }));
	}

	function saveUniverse(port: string, value: string) {
		const n = value.trim() ? Number(value) : null;
		if (n !== null && (!Number.isInteger(n) || n < 1)) return;
		if ((device.portUniverses[port] ?? null) === n) return;
		run(setCablingPortUniverse({ id: device.id, port, universe: n }));
	}
</script>

<table class="w-full text-sm">
	<thead class="text-left text-xs text-muted-foreground">
		<tr>
			<th class="py-1 pr-2 font-medium">Port</th>
			<th class="py-1 pr-2 font-medium">What sits on it</th>
			<th class="py-1 pr-2 font-medium">Cabled to</th>
		</tr>
	</thead>
	<tbody>
		{#each ports as p (p.name)}
			{@const far = otherEnd(view, device.id, p.name)}
			<tr class="border-t align-top">
				<td class="py-1 pr-2 whitespace-nowrap">
					<span
						class="mr-1 inline-block size-2 rounded-full"
						style="background:{SIGNAL_COLORS[p.signal]}"
						title={portSignalLabel(p.signal)}
					></span>
					<span class="font-medium">{p.name}</span>
					<span class="text-xs text-muted-foreground">{portDirLabel(p.dir)} · {p.connector}</span>
					{#if p.signal === 'dmx' && p.dir !== 'in' && (device.portUniverses[p.name] || !device.ports.some((q) => q.signal === 'dmx' && q.dir === 'in'))}
						<label class="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
							Sends universe
							<input
								type="number"
								min="1"
								class="h-6 w-16 rounded border border-input bg-transparent px-1 text-xs"
								value={device.portUniverses[p.name] ?? ''}
								disabled={!canEdit || busy}
								onchange={(e) => saveUniverse(p.name, e.currentTarget.value)}
							/>
						</label>
					{/if}
				</td>
				<td class="py-1 pr-2">
					{#if canEdit}
						<input
							class="h-7 w-full min-w-28 rounded-md border border-input bg-transparent px-2 text-sm"
							value={device.portLabels[p.name] ?? ''}
							placeholder="—"
							onchange={(e) => saveLabel(p.name, e.currentTarget.value)}
						/>
					{:else}
						{device.portLabels[p.name] ?? ''}
					{/if}
				</td>
				<td class="py-1 pr-2">
					{#if far}
						<div class="flex items-start gap-2">
							<div class="min-w-0 flex-1">
								<div class={far.count > 1 ? 'text-destructive' : ''}>
									{endText(view, far.deviceId, far.port)}
									{#if far.count > 1}
										<span class="text-xs">(+{far.count - 1})</span>
									{/if}
								</div>
								<div class="text-xs text-muted-foreground">
									{[
										far.connection.label,
										far.connection.cableType,
										formatMeters(far.connection.lengthCm)
									]
										.filter(Boolean)
										.join(' · ')}
								</div>
							</div>
							{#if canEdit}
								<button
									type="button"
									class="rounded px-1.5 text-muted-foreground hover:bg-muted hover:text-destructive"
									title="Unplug"
									aria-label="Unplug"
									disabled={busy}
									onclick={() =>
										run(deleteCablingConnections({ productionId, ids: [far.connection.id] }))}
									>×</button
								>
							{/if}
						</div>
					{:else if canEdit}
						{#if picking === p.name}
							<PortPicker
								candidates={candidatesFor(view, device.id, p.name)}
								oncancel={() => {
									if (picking === p.name) picking = null;
								}}
								onpick={(c) => {
									picking = null;
									run(
										connect(
											view,
											productionId,
											{ deviceId: device.id, port: p.name },
											{ deviceId: c.deviceId, port: c.port }
										)
									);
								}}
							/>
						{:else}
							<button
								type="button"
								class="h-7 w-full rounded-md border border-dashed px-2 text-left text-sm text-muted-foreground hover:border-solid hover:text-foreground"
								disabled={busy}
								onclick={() => (picking = p.name)}>Connect…</button
							>
						{/if}
					{:else}
						<span class="text-muted-foreground">—</span>
					{/if}
				</td>
			</tr>
		{/each}
	</tbody>
</table>
