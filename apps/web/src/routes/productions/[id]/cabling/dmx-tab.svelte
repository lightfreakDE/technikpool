<script lang="ts">
	// The DMX patch as the cables make it: which universe each fixture hangs on,
	// and the address it gets in the order the line reaches it. Pinned addresses
	// stay put; the rest fill in around them.
	import { toast } from 'svelte-sonner';
	import { tick } from 'svelte';
	import { getErrorMessage, plural } from '#lib/utils.js';
	import { naturalCompare } from '#lib/sort.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { DMX_ALIGN_MODES, dmxChain, freeDmxPorts, type DmxAlign } from '#lib/cabling.js';
	import { dmxAlignLabel } from '#lib/cabling-issues.svelte.js';
	import {
		layCablingDmxChain,
		saveCablingUniverse,
		setCablingPortUniverse
	} from '#lib/remote/cabling.remote.js';
	import { parseMeters, type Focus, type View } from './cabling-view.js';

	let {
		view,
		productionId,
		focus,
		onshow
	}: {
		view: View;
		productionId: string;
		focus: Focus;
		onshow: (f: Focus) => void;
	} = $props();

	let data = $derived(view.data);
	let canEdit = $derived(data.canEdit);
	let dmx = $derived(view.analysis.dmx);
	let busy = $state(false);

	async function run<T>(p: Promise<T>): Promise<T | undefined> {
		busy = true;
		try {
			return await p;
		} catch (err) {
			toast.error(getErrorMessage(err));
		} finally {
			busy = false;
		}
	}

	let focusUniverses = $derived(new Set(focus?.kind === 'universe' ? focus.ids : []));
	$effect(() => {
		const first = focus?.kind === 'universe' ? focus.ids[0] : null;
		if (first) tick().then(() => document.getElementById(`universe-${first}`)?.scrollIntoView());
	});

	// Outputs that start a line: a node's or desk's DMX outs. A fixture's Thru
	// carries what came in, so only devices without a DMX input count, plus
	// any output already given a universe.
	let outputs = $derived(
		data.devices
			.flatMap((d) =>
				d.ports
					.filter(
						(p) =>
							p.signal === 'dmx' &&
							p.dir !== 'in' &&
							(d.portUniverses[p.name] ||
								!d.ports.some((q) => q.signal === 'dmx' && q.dir === 'in'))
					)
					.map((p) => ({ device: d, port: p.name, universe: d.portUniverses[p.name] ?? null }))
			)
			.sort(
				(a, b) => naturalCompare(a.device.name, b.device.name) || naturalCompare(a.port, b.port)
			)
	);

	let unassigned = $derived(
		data.devices.filter((d) => d.footprint > 0 && !dmx.fixtures.get(d.id)?.universe)
	);

	function setOutputUniverse(deviceId: string, port: string, value: string) {
		const n = value.trim() ? Number(value) : null;
		if (n !== null && (!Number.isInteger(n) || n < 1)) return;
		run(setCablingPortUniverse({ id: deviceId, port, universe: n }));
	}

	function saveSettings(number: number, name: string | null, align: DmxAlign) {
		run(saveCablingUniverse({ productionId, number, name, align }));
	}

	// ── Laying a line ────────────────────────────────────────────────────
	let startDevice = $state('');
	let startPort = $state('');
	let sequence = $state<string[]>([]);
	let cableType = $state('DMX');
	let length = $state('');
	let pool = $derived(
		data.devices
			.filter((d) => d.id !== startDevice && freeDmxPorts(d, view.analysis.portUse).input)
			.sort(
				(a, b) =>
					naturalCompare(view.areaName(a.areaId), view.areaName(b.areaId)) ||
					naturalCompare(a.name, b.name)
			)
	);
	let starts = $derived(
		data.devices
			.filter((d) => freeDmxPorts(d, view.analysis.portUse).output)
			.sort((a, b) => naturalCompare(a.name, b.name))
	);
	let startPorts = $derived(
		view.byId
			.get(startDevice)
			?.ports.filter(
				(p) =>
					p.signal === 'dmx' &&
					p.dir !== 'in' &&
					!view.analysis.portUse.has(`${startDevice}\u0000${p.name}`)
			) ?? []
	);
	function toggle(id: string) {
		sequence = sequence.includes(id) ? sequence.filter((x) => x !== id) : [...sequence, id];
	}
	async function lay() {
		if (!startDevice || !sequence.length) return;
		const n = await run(
			layCablingDmxChain({
				productionId,
				startDeviceId: startDevice,
				startPort: startPort || startPorts[0]?.name || null,
				deviceIds: sequence,
				cableType: cableType || null,
				lengthCm: parseMeters(length)
			})
		);
		if (n !== undefined) {
			toast.success(plural(n, ['One cable laid.', '# cables laid.']));
			if (n < sequence.length) {
				toast.warning('The line stopped at a device without a free DMX input or output.');
			}
			sequence = [];
		}
	}

	function chainOf(deviceId: string, port: string) {
		return dmxChain(view.plan, deviceId, port)
			.map((s) => view.byId.get(s.deviceId)?.name)
			.join(' → ');
	}
</script>

<div class="space-y-6">
	<!-- Outputs -->
	<section class="space-y-2">
		<h2 class="text-lg font-semibold">DMX outputs</h2>
		{#if outputs.length}
			<div class="overflow-x-auto rounded-lg border">
				<table class="w-full text-sm">
					<thead class="bg-muted/40 text-left text-xs text-muted-foreground">
						<tr>
							<th class="px-2 py-2 font-medium">Output</th>
							<th class="px-2 py-2 font-medium">Universe</th>
							<th class="px-2 py-2 font-medium">Line</th>
						</tr>
					</thead>
					<tbody>
						{#each outputs as o (o.device.id + o.port)}
							<tr class="border-t">
								<td class="px-2 py-1.5 whitespace-nowrap">
									<span class="font-medium">{o.device.name}</span> · {o.port}
								</td>
								<td class="px-2 py-1.5">
									<input
										type="number"
										min="1"
										class="h-7 w-20 rounded border border-input bg-transparent px-1"
										value={o.universe ?? ''}
										disabled={!canEdit || busy}
										onchange={(e) => setOutputUniverse(o.device.id, o.port, e.currentTarget.value)}
									/>
								</td>
								<td class="px-2 py-1.5 text-muted-foreground"
									>{chainOf(o.device.id, o.port) || '—'}</td
								>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="text-sm text-muted-foreground">
				No device in the plan sends DMX yet — add a desk or node whose panel has DMX outputs.
			</p>
		{/if}
	</section>

	<!-- Laying a line -->
	{#if canEdit && starts.length}
		<section class="space-y-3 rounded-lg border p-4">
			<h2 class="text-lg font-semibold">Lay a DMX line</h2>
			<p class="text-sm text-muted-foreground">
				Pick where the line starts, then click the fixtures in the order the cable runs. Each gets a
				cable from the previous one's free output into its free input.
			</p>
			<div class="flex flex-wrap items-end gap-3">
				<label class="space-y-1 text-sm">
					<span class="block text-xs text-muted-foreground">Starts at</span>
					<select
						class="h-8 rounded-md border border-input bg-background px-2"
						bind:value={startDevice}
						onchange={() => {
							startPort = '';
							sequence = sequence.filter((id) => id !== startDevice);
						}}
					>
						<option value="" disabled>Device…</option>
						{#each starts as d (d.id)}
							<option value={d.id}>{d.name}</option>
						{/each}
					</select>
				</label>
				{#if startPorts.length > 1}
					<label class="space-y-1 text-sm">
						<span class="block text-xs text-muted-foreground">Output</span>
						<select
							class="h-8 rounded-md border border-input bg-background px-2"
							bind:value={startPort}
						>
							<option value="">{startPorts[0].name}</option>
							{#each startPorts.slice(1) as p (p.name)}
								<option value={p.name}>{p.name}</option>
							{/each}
						</select>
					</label>
				{/if}
				<label class="space-y-1 text-sm">
					<span class="block text-xs text-muted-foreground">Cable</span>
					<input
						class="h-8 w-32 rounded-md border border-input bg-transparent px-2"
						bind:value={cableType}
					/>
				</label>
				<label class="space-y-1 text-sm">
					<span class="block text-xs text-muted-foreground">Length each (m)</span>
					<input
						class="h-8 w-20 rounded-md border border-input bg-transparent px-2"
						inputmode="decimal"
						bind:value={length}
					/>
				</label>
				<Button size="sm" disabled={!startDevice || !sequence.length || busy} onclick={lay}
					>Lay line ({sequence.length})</Button
				>
			</div>
			{#if startDevice}
				<ul class="flex flex-wrap gap-1.5">
					{#each pool as d (d.id)}
						{@const at = sequence.indexOf(d.id)}
						<li>
							<button
								type="button"
								class="rounded-md border px-2 py-1 text-sm {at >= 0
									? 'border-primary bg-primary text-primary-foreground'
									: 'hover:bg-muted'}"
								onclick={() => toggle(d.id)}
							>
								{#if at >= 0}<span class="mr-1 font-semibold">{at + 1}.</span>{/if}{d.name}
								<span class="text-xs opacity-70">{view.areaName(d.areaId)}</span>
							</button>
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	{/if}

	<!-- Universes -->
	{#each dmx.universes as u (u.number)}
		{@const pct = Math.round((u.used / 512) * 100)}
		<section
			id="universe-{u.number}"
			class="space-y-3 rounded-lg border p-4 {focusUniverses.has(String(u.number))
				? 'ring-2 ring-amber-500/60'
				: ''}"
		>
			<div class="flex flex-wrap items-center gap-3">
				<h2 class="text-lg font-semibold">Universe {u.number}</h2>
				<input
					class="h-8 w-48 rounded-md border border-input bg-transparent px-2 text-sm"
					placeholder="Name, e.g. Front truss"
					value={u.name ?? ''}
					disabled={!canEdit}
					onchange={(e) => saveSettings(u.number, e.currentTarget.value, u.align)}
				/>
				<select
					class="h-8 rounded-md border border-input bg-background px-2 text-sm"
					value={u.align}
					disabled={!canEdit}
					onchange={(e) => saveSettings(u.number, u.name, e.currentTarget.value as DmxAlign)}
				>
					{#each DMX_ALIGN_MODES as m (m)}
						<option value={m}>{dmxAlignLabel(m)}</option>
					{/each}
				</select>
				<span
					class="ml-auto text-sm {pct >= 90
						? 'font-semibold text-destructive'
						: 'text-muted-foreground'}">{u.used} / 512 · {pct} %</span
				>
			</div>
			<div class="relative h-3 overflow-hidden rounded bg-muted">
				{#each u.fixtures.filter((f) => f.address && !f.linkId) as f (f.deviceId)}
					<div
						class="absolute inset-y-0 border-r border-background {f.problem
							? 'bg-destructive'
							: 'bg-red-500/70'}"
						style="left:{((f.address! - 1) / 512) * 100}%;width:{(f.footprint / 512) * 100}%"
						title="{view.byId.get(f.deviceId)?.name} {f.address}–{f.address! + f.footprint - 1}"
					></div>
				{/each}
			</div>
			{#if u.fixtures.length}
				<table class="w-full text-sm">
					<thead class="text-left text-xs text-muted-foreground">
						<tr>
							<th class="py-1 pr-2 font-medium">Address</th>
							<th class="py-1 pr-2 font-medium">Device</th>
							<th class="py-1 pr-2 font-medium">Channels</th>
							<th class="py-1 pr-2 font-medium">Area</th>
							<th class="py-1 pr-2 font-medium">Line</th>
						</tr>
					</thead>
					<tbody>
						{#each u.fixtures as f (f.deviceId)}
							{@const d = view.byId.get(f.deviceId)!}
							<tr class="border-t {f.problem ? 'text-destructive' : ''}">
								<td class="py-1 pr-2 font-mono whitespace-nowrap">
									{#if f.address}
										{f.address}–{f.address + f.footprint - 1}
									{:else}
										—
									{/if}
									{#if f.pinned}<span title="Pinned" class="ml-1">📌</span>{/if}
								</td>
								<td class="py-1 pr-2">
									<button
										type="button"
										class="text-left hover:underline"
										onclick={() => onshow({ kind: 'device', ids: [d.id] })}>{d.name}</button
									>
									<span class="text-xs text-muted-foreground">{d.productName}</span>
									{#if f.linkId}
										<span class="text-xs text-muted-foreground"
											>= {view.byId.get(f.linkId)?.name}</span
										>
									{/if}
								</td>
								<td class="py-1 pr-2">
									{f.footprint}
									{#if d.dmxModes.length}
										<span class="text-xs text-muted-foreground"
											>{(d.dmxModes.find((m) => m.id === d.dmxModeId) ?? d.dmxModes[0]).name}</span
										>
									{/if}
								</td>
								<td class="py-1 pr-2">{view.areaName(d.areaId)}</td>
								<td class="py-1 pr-2 text-xs text-muted-foreground">
									{f.via === 'manual' ? 'Set by hand' : f.source}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{:else}
				<p class="text-sm text-muted-foreground">No fixture on this universe yet.</p>
			{/if}
		</section>
	{/each}

	{#if unassigned.length}
		<section class="space-y-2 rounded-lg border border-amber-500/40 p-4">
			<h2 class="font-semibold">Fixtures without a universe</h2>
			<p class="text-sm text-muted-foreground">
				Not on any DMX line yet. Cable them, or set a universe by hand for wireless DMX.
			</p>
			<ul class="flex flex-wrap gap-2 text-sm">
				{#each unassigned as d (d.id)}
					<li>
						<button
							type="button"
							class="rounded border px-2 py-0.5 hover:bg-muted"
							onclick={() => onshow({ kind: 'device', ids: [d.id] })}
							>{d.name} · {d.footprint} ch</button
						>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if !dmx.universes.length && !unassigned.length}
		<p class="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
			No fixtures with DMX channels in the plan. A fixture's channel count comes from its product's
			DMX modes, or can be set on the device.
		</p>
	{/if}
</div>
