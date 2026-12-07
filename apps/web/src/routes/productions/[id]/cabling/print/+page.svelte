<script lang="ts">
	// The cabling plan on paper, for the people laying it: the cable list by
	// area, each device's patch, the DMX patch, the network, what to pack, the
	// signal flow and the open points. A print route — awaits, no app shell.
	import { page } from '$app/state';
	import { SvelteSet } from 'svelte/reactivity';
	import { naturalCompare } from '#lib/sort.js';
	import {
		FLOW_GROUPS,
		cableSummary,
		connectionSignal,
		flowLayout,
		formatMeters,
		orient,
		type FlowGroup
	} from '#lib/cabling.js';
	import {
		cablingIssueText,
		connectionStatusLabel,
		flowGroupLabel
	} from '#lib/cabling-issues.svelte.js';
	import { portSignalLabel } from '#lib/port-signals.svelte.js';
	import { getCabling } from '#lib/remote/cabling.remote.js';
	import { buildView, endText, otherEnd } from '../cabling-view.js';
	import FlowDiagram from '../flow-diagram.svelte';

	const productionId = $derived(page.params.id as string);

	type Part = 'cables' | 'patch' | 'dmx' | 'network' | 'packing' | 'flow' | 'checks';
	function parts(): { id: Part; label: string }[] {
		return [
			{ id: 'cables', label: 'Cable list' },
			{ id: 'patch', label: 'Patch per device' },
			{ id: 'dmx', label: 'DMX patch' },
			{ id: 'network', label: 'Network' },
			{ id: 'packing', label: 'Cables to pack' },
			{ id: 'flow', label: 'Signal flow' },
			{ id: 'checks', label: 'Open points' }
		];
	}
	const chosen = new SvelteSet<Part>(['cables', 'patch', 'dmx', 'network', 'packing', 'flow']);
	function noAreaLabel() {
		return 'No area';
	}
	function formatDate(d: Date | string | null | undefined) {
		return d ? new Date(d).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '';
	}
</script>

<svelte:head>
	<title>Cabling plan</title>
	<style>
		@page {
			size: A4;
			margin: 12mm;
		}
		.cabling-print {
			--background: #fff;
			--foreground: #111;
			--card: #fff;
			--muted: #f1f4f9;
			--muted-foreground: #6b7280;
			--border: #9aa3b2;
			color: #111;
			background: #fff;
		}
		.cabling-print table {
			border-collapse: collapse;
			width: 100%;
			font-size: 9pt;
		}
		.cabling-print th,
		.cabling-print td {
			border: 1px solid #d4d4d8;
			padding: 2px 4px;
			text-align: left;
			vertical-align: top;
		}
		.cabling-print th {
			background: #f4f4f5;
		}
		.cabling-print section {
			break-before: page;
		}
		.cabling-print section:first-of-type {
			break-before: auto;
		}
		.cabling-print .keep {
			break-inside: avoid;
		}
		@media print {
			.no-print {
				display: none !important;
			}
		}
	</style>
</svelte:head>

{#if true}
	{@const data = await getCabling(productionId)}
	{@const view = buildView(data, noAreaLabel())}
	{@const conns = data.connections
		.map((c) => {
			const { from, to } = orient(c, view.byId);
			return { c, from, to, signal: connectionSignal(c, view.byId) };
		})
		.sort(
			(a, b) =>
				naturalCompare(
					view.areaName(view.byId.get(a.from.deviceId)?.areaId ?? null),
					view.areaName(view.byId.get(b.from.deviceId)?.areaId ?? null)
				) ||
				naturalCompare(a.c.label ?? '~', b.c.label ?? '~') ||
				naturalCompare(
					endText(view, a.from.deviceId, a.from.port),
					endText(view, b.from.deviceId, b.from.port)
				)
		)}
	{@const patched = data.devices.filter((d) =>
		d.ports.some((p) => d.portLabels[p.name] || view.analysis.portUse.has(`${d.id}\u0000${p.name}`))
	)}
	{@const groups = (Object.keys(FLOW_GROUPS) as FlowGroup[]).filter(
		(g) => g !== 'all' && flowLayout(view.plan, g, () => '')
	)}

	<div
		class="no-print sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b bg-background p-3 text-sm"
	>
		{#each parts() as p (p.id)}
			<label class="flex items-center gap-1">
				<input
					type="checkbox"
					checked={chosen.has(p.id)}
					onchange={(e) => (e.currentTarget.checked ? chosen.add(p.id) : chosen.delete(p.id))}
				/>
				{p.label}
			</label>
		{/each}
		<button
			type="button"
			class="ml-auto rounded-md bg-primary px-3 py-1.5 text-primary-foreground"
			onclick={() => window.print()}>Print</button
		>
	</div>

	<div class="cabling-print mx-auto max-w-[190mm] space-y-6 p-4 text-[10pt]">
		<header class="keep">
			<h1 class="text-xl font-bold">Cabling plan — {data.production.name}</h1>
			<p class="text-[9pt] text-[#6b7280]">
				{data.production.organizationName}
				{#if data.production.venueName}· {data.production.venueName}{/if}
				{#if data.production.startDate}· {formatDate(data.production.startDate)}{/if}
				· {data.devices.length} devices · {data.connections.length} cables · printed {formatDate(
					new Date()
				)}
			</p>
		</header>

		{#if chosen.has('cables') && conns.length}
			<section>
				<h2 class="mb-2 text-lg font-semibold">Cable list</h2>
				<table>
					<thead>
						<tr>
							<th>No.</th>
							<th>Signal</th>
							<th>From</th>
							<th>Leading to</th>
							<th>Cable</th>
							<th>Length</th>
							<th>✓</th>
						</tr>
					</thead>
					<tbody>
						{#each conns as r (r.c.id)}
							{@const fd = view.byId.get(r.from.deviceId)}
							{@const td = view.byId.get(r.to.deviceId)}
							<tr class="keep">
								<td><b>{r.c.label ?? ''}</b></td>
								<td>{portSignalLabel(r.signal)}</td>
								<td>
									{endText(view, r.from.deviceId, r.from.port)}
									<div class="text-[8pt] text-[#6b7280]">
										{view.areaName(fd?.areaId ?? null)}{fd?.portLabels[r.from.port]
											? ` · ${fd.portLabels[r.from.port]}`
											: ''}
									</div>
								</td>
								<td>
									{endText(view, r.to.deviceId, r.to.port)}
									<div class="text-[8pt] text-[#6b7280]">
										{view.areaName(td?.areaId ?? null)}{td?.portLabels[r.to.port]
											? ` · ${td.portLabels[r.to.port]}`
											: ''}
									</div>
								</td>
								<td>
									{r.c.cableType ?? ''}
									{#if r.c.notes}<div class="text-[8pt]">{r.c.notes}</div>{/if}
								</td>
								<td class="whitespace-nowrap">{formatMeters(r.c.lengthCm)}</td>
								<td class="w-8 text-center text-[8pt]"
									>{r.c.status === 'planned' ? '' : connectionStatusLabel(r.c.status)}</td
								>
							</tr>
						{/each}
					</tbody>
				</table>
			</section>
		{/if}

		{#if chosen.has('patch') && patched.length}
			<section>
				<h2 class="mb-2 text-lg font-semibold">Patch per device</h2>
				<div class="space-y-4">
					{#each patched as d (d.id)}
						<div class="keep">
							<h3 class="font-semibold">
								{d.name}
								<span class="text-[9pt] font-normal text-[#6b7280]"
									>{d.productName} · {view.areaName(d.areaId)}{d.ip ? ` · ${d.ip}` : ''}</span
								>
							</h3>
							<table>
								<thead>
									<tr>
										<th>Port</th>
										<th>What sits on it</th>
										<th>Cabled to</th>
										<th>No.</th>
									</tr>
								</thead>
								<tbody>
									{#each d.ports.filter((p) => d.portLabels[p.name] || view.analysis.portUse.has(`${d.id}\u0000${p.name}`)) as p (p.name)}
										{@const far = otherEnd(view, d.id, p.name)}
										<tr>
											<td class="whitespace-nowrap">{p.name}</td>
											<td>{d.portLabels[p.name] ?? ''}</td>
											<td>{far ? endText(view, far.deviceId, far.port) : ''}</td>
											<td>{far?.connection.label ?? ''}</td>
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					{/each}
				</div>
			</section>
		{/if}

		{#if chosen.has('dmx') && view.analysis.dmx.universes.length}
			<section>
				<h2 class="mb-2 text-lg font-semibold">DMX patch</h2>
				<div class="space-y-4">
					{#each view.analysis.dmx.universes as u (u.number)}
						<div class="keep">
							<h3 class="font-semibold">
								Universe {u.number}{u.name ? ` — ${u.name}` : ''}
								<span class="text-[9pt] font-normal text-[#6b7280]"
									>{u.used} / 512 · {u.sources
										.map((s) => endText(view, s.deviceId, s.port))
										.join(', ')}</span
								>
							</h3>
							<table>
								<thead>
									<tr>
										<th>Address</th>
										<th>Device</th>
										<th>Product · mode</th>
										<th>Channels</th>
										<th>Area</th>
									</tr>
								</thead>
								<tbody>
									{#each u.fixtures as f (f.deviceId)}
										{@const d = view.byId.get(f.deviceId)!}
										{@const mode = d.dmxModes.find((m) => m.id === d.dmxModeId) ?? d.dmxModes[0]}
										<tr>
											<td class="font-mono whitespace-nowrap"
												><b>{f.address ?? '—'}</b>{f.address
													? `–${f.address + f.footprint - 1}`
													: ''}</td
											>
											<td>
												{d.name}{f.linkId ? ` (= ${view.byId.get(f.linkId)?.name})` : ''}
											</td>
											<td>{d.productName}{mode ? ` · ${mode.name}` : ''}</td>
											<td>{f.footprint}</td>
											<td>{view.areaName(d.areaId)}</td>
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					{/each}
				</div>
			</section>
		{/if}

		{#if chosen.has('network')}
			{@const net = data.devices
				.filter((d) => d.ip)
				.sort((a, b) =>
					naturalCompare(
						a
							.ip!.split('.')
							.map((n) => n.padStart(3, '0'))
							.join('.'),
						b
							.ip!.split('.')
							.map((n) => n.padStart(3, '0'))
							.join('.')
					)
				)}
			{#if net.length}
				<section>
					<h2 class="mb-2 text-lg font-semibold">Network</h2>
					<table>
						<thead>
							<tr>
								<th>IP address</th>
								<th>Device</th>
								<th>Area</th>
							</tr>
						</thead>
						<tbody>
							{#each net as d (d.id)}
								<tr>
									<td class="font-mono">{d.ip}</td>
									<td>{d.name} <span class="text-[#6b7280]">{d.productName}</span></td>
									<td>{view.areaName(d.areaId)}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</section>
			{/if}
		{/if}

		{#if chosen.has('packing') && data.connections.length}
			{@const adapters = view.analysis.issues.filter((i) => i.code === 'adapter_needed')}
			<section>
				<h2 class="mb-2 text-lg font-semibold">Cables to pack</h2>
				<table class="keep">
					<thead>
						<tr>
							<th>Count</th>
							<th>Cable</th>
							<th>Length</th>
							<th>✓</th>
						</tr>
					</thead>
					<tbody>
						{#each cableSummary(data.connections) as s (s.cableType + s.lengthCm)}
							<tr>
								<td><b>{s.count}×</b></td>
								<td>{s.cableType || '—'}</td>
								<td>{formatMeters(s.lengthCm) || '—'}</td>
								<td class="w-8"></td>
							</tr>
						{/each}
						{#each adapters as a (a.params[0])}
							<tr>
								<td><b>{a.params[1]}×</b></td>
								<td>Adapter {a.params[0]}</td>
								<td></td>
								<td class="w-8"></td>
							</tr>
						{/each}
					</tbody>
				</table>
			</section>
		{/if}

		{#if chosen.has('flow')}
			{#each groups as g (g)}
				<section>
					<h2 class="mb-2 text-lg font-semibold">Signal flow — {flowGroupLabel(g)}</h2>
					<FlowDiagram {view} group={g} fit />
				</section>
			{/each}
		{/if}

		{#if chosen.has('checks') && view.analysis.issues.length}
			<section>
				<h2 class="mb-2 text-lg font-semibold">Open points</h2>
				<ul class="list-disc space-y-1 pl-5">
					{#each view.analysis.issues as issue, i (i)}
						<li>{cablingIssueText(issue)}</li>
					{/each}
				</ul>
			</section>
		{/if}
	</div>
{/if}
