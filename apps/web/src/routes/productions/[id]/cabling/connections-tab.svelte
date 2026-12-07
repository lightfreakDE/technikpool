<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { SvelteSet } from 'svelte/reactivity';
	import { tick } from 'svelte';
	import { getErrorMessage, plural } from '#lib/utils.js';
	import { naturalCompare } from '#lib/sort.js';
	import { confirmAction } from '#lib/confirm.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Modal } from '#lib/components/ui/modal/index.js';
	import {
		CONNECTION_STATUSES,
		SIGNAL_COLORS,
		cableSummary,
		connectionSignal,
		formatMeters,
		orient,
		suggestCableType,
		type PlanConnection
	} from '#lib/cabling.js';
	import { PORT_SIGNALS, type PortSignal } from '#lib/ports.js';
	import { portSignalLabel } from '#lib/port-signals.svelte.js';
	import { connectionStatusLabel } from '#lib/cabling-issues.svelte.js';
	import {
		deleteCablingConnections,
		numberCablingConnections,
		saveCablingConnection,
		updateCablingConnections
	} from '#lib/remote/cabling.remote.js';
	import { metersInput, parseMeters, portOf, type Focus, type View } from './cabling-view.js';

	let { view, productionId, focus }: { view: View; productionId: string; focus: Focus } = $props();

	let data = $derived(view.data);
	let canEdit = $derived(data.canEdit);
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

	let search = $state('');
	let signalFilter = $state<PortSignal | ''>('');
	let statusFilter = $state('');
	const selected = new SvelteSet<string>();
	let focusIds = $derived(new Set(focus?.kind === 'connection' ? focus.ids : []));

	type Row = {
		c: PlanConnection;
		signal: PortSignal;
		from: { deviceId: string; port: string };
		to: { deviceId: string; port: string };
		fromText: string;
		toText: string;
		fromArea: string;
		toArea: string;
	};
	let rows = $derived.by(() => {
		const out: Row[] = data.connections.map((c) => {
			const { from, to } = orient(c, view.byId);
			const fd = view.byId.get(from.deviceId);
			const td = view.byId.get(to.deviceId);
			return {
				c,
				signal: connectionSignal(c, view.byId),
				from,
				to,
				fromText: `${fd?.name ?? '?'} · ${from.port}`,
				toText: `${td?.name ?? '?'} · ${to.port}`,
				fromArea: fd?.areaId ? view.areaName(fd.areaId) : '',
				toArea: td?.areaId ? view.areaName(td.areaId) : ''
			};
		});
		out.sort(
			(a, b) =>
				naturalCompare(a.c.label ?? '~', b.c.label ?? '~') || naturalCompare(a.fromText, b.fromText)
		);
		return out;
	});
	let shown = $derived.by(() => {
		const q = search.trim().toLowerCase();
		return rows.filter(
			(r) =>
				(focusIds.size === 0 || focusIds.has(r.c.id)) &&
				(!signalFilter || r.signal === signalFilter) &&
				(!statusFilter || r.c.status === statusFilter) &&
				(!q ||
					[r.c.label, r.fromText, r.toText, r.fromArea, r.toArea, r.c.cableType, r.c.notes]
						.filter(Boolean)
						.some((s) => s!.toLowerCase().includes(q)))
		);
	});
	let summary = $derived(cableSummary(data.connections));
	let adapters = $derived(view.analysis.issues.filter((i) => i.code === 'adapter_needed'));
	let usedTypes = $derived(
		[...new Set(data.connections.map((c) => c.cableType?.trim()).filter(Boolean) as string[])].sort(
			naturalCompare
		)
	);

	$effect(() => {
		if (focusIds.size) tick().then(() => document.getElementById('cables')?.scrollIntoView());
	});

	// ── Editing one cable ───────────────────────────────────────────────
	let editOpen = $state(false);
	let draft = $state({
		id: null as string | null,
		aDeviceId: '',
		aPort: '',
		bDeviceId: '',
		bPort: '',
		label: '',
		cableType: '',
		length: '',
		status: 'planned' as (typeof CONNECTION_STATUSES)[number],
		notes: ''
	});
	let devicesSorted = $derived(data.devices.slice().sort((a, b) => naturalCompare(a.name, b.name)));
	let typeTouched = $state(false);

	function openEdit(c: PlanConnection | null) {
		typeTouched = !!c?.cableType;
		draft = {
			id: c?.id ?? null,
			aDeviceId: c?.aDeviceId ?? '',
			aPort: c?.aPort ?? '',
			bDeviceId: c?.bDeviceId ?? '',
			bPort: c?.bPort ?? '',
			label: c?.label ?? '',
			cableType: c?.cableType ?? '',
			length: metersInput(c?.lengthCm ?? null),
			status: (CONNECTION_STATUSES as readonly string[]).includes(c?.status ?? '')
				? (c!.status as (typeof CONNECTION_STATUSES)[number])
				: 'planned',
			notes: c?.notes ?? ''
		};
		editOpen = true;
	}

	function suggest() {
		if (typeTouched) return;
		const t = suggestCableType(
			portOf(view, draft.aDeviceId, draft.aPort),
			portOf(view, draft.bDeviceId, draft.bPort)
		);
		if (t) draft.cableType = t;
	}

	function endTitle(end: string) {
		return end === 'a' ? 'From' : 'Leading to';
	}
	function portsOf(deviceId: string) {
		return view.byId.get(deviceId)?.ports ?? [];
	}
	function taken(deviceId: string, port: string) {
		const list = view.analysis.portUse.get(`${deviceId}\u0000${port}`) ?? [];
		return list.some((c) => c.id !== draft.id);
	}

	async function saveDraft() {
		if (!draft.aDeviceId || !draft.aPort || !draft.bDeviceId || !draft.bPort) return;
		const ok = await run(
			saveCablingConnection({
				productionId,
				id: draft.id,
				aDeviceId: draft.aDeviceId,
				aPort: draft.aPort,
				bDeviceId: draft.bDeviceId,
				bPort: draft.bPort,
				label: draft.label,
				cableType: draft.cableType,
				lengthCm: parseMeters(draft.length),
				status: draft.status,
				notes: draft.notes
			})
		);
		if (ok) editOpen = false;
	}

	async function remove(ids: string[]) {
		const yes = await confirmAction({
			title: plural(ids.length, ['Delete this cable?', 'Delete # cables?']),
			confirmLabel: 'Delete',
			destructive: true
		});
		if (!yes) return;
		await run(deleteCablingConnections({ productionId, ids }));
		for (const id of ids) selected.delete(id);
		editOpen = false;
	}

	async function numberAll() {
		const n = await run(numberCablingConnections(productionId));
		if (n !== undefined) {
			toast.success(
				n
					? plural(n, ['One cable got a number.', '# cables got a number.'])
					: 'Every cable already has a number.'
			);
		}
	}
</script>

<div class="space-y-6">
	<div class="flex flex-wrap items-center gap-2">
		<input
			class="h-8 w-56 rounded-md border border-input bg-transparent px-2 text-sm"
			placeholder="Search…"
			bind:value={search}
		/>
		<select
			class="h-8 rounded-md border border-input bg-background px-2 text-sm"
			bind:value={signalFilter}
		>
			<option value="">All signals</option>
			{#each PORT_SIGNALS as s (s)}
				<option value={s}>{portSignalLabel(s)}</option>
			{/each}
		</select>
		<select
			class="h-8 rounded-md border border-input bg-background px-2 text-sm"
			bind:value={statusFilter}
		>
			<option value="">Every status</option>
			{#each CONNECTION_STATUSES as s (s)}
				<option value={s}>{connectionStatusLabel(s)}</option>
			{/each}
		</select>
		{#if focusIds.size}
			<span class="rounded bg-amber-500/15 px-2 py-1 text-xs">
				{plural(focusIds.size, [
					'Showing the cable from the check',
					'Showing # cables from the check'
				])}
			</span>
		{/if}
		{#if canEdit}
			<div class="ml-auto flex flex-wrap gap-2">
				<Button size="sm" variant="outline" disabled={busy} onclick={numberAll}
					>Number cables</Button
				>
				<Button size="sm" icon="add" onclick={() => openEdit(null)}>New cable</Button>
			</div>
		{/if}
	</div>

	{#if canEdit && selected.size}
		<div class="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
			<span>{selected.size} selected</span>
			{#each CONNECTION_STATUSES as s (s)}
				<Button
					size="sm"
					variant="outline"
					disabled={busy}
					onclick={() =>
						run(updateCablingConnections({ productionId, ids: [...selected], status: s }))}
					>{connectionStatusLabel(s)}</Button
				>
			{/each}
			<Button size="sm" variant="destructive" icon="delete" onclick={() => remove([...selected])}
				>Delete</Button
			>
			<button
				type="button"
				class="ml-auto underline-offset-2 hover:underline"
				onclick={() => selected.clear()}>Clear selection</button
			>
		</div>
	{/if}

	<div id="cables" class="overflow-x-auto rounded-lg border">
		<table class="w-full text-sm">
			<thead class="bg-muted/40 text-left text-xs text-muted-foreground">
				<tr>
					{#if canEdit}
						<th class="w-8 px-2 py-2">
							<input
								type="checkbox"
								aria-label="Select all"
								checked={shown.length > 0 && shown.every((r) => selected.has(r.c.id))}
								onchange={(e) => {
									for (const r of shown) {
										if (e.currentTarget.checked) selected.add(r.c.id);
										else selected.delete(r.c.id);
									}
								}}
							/>
						</th>
					{/if}
					<th class="px-2 py-2 font-medium">No.</th>
					<th class="px-2 py-2 font-medium">From</th>
					<th class="px-2 py-2 font-medium">Leading to</th>
					<th class="px-2 py-2 font-medium">Cable</th>
					<th class="px-2 py-2 font-medium">Length</th>
					<th class="px-2 py-2 font-medium">Status</th>
					<th class="px-2 py-2"></th>
				</tr>
			</thead>
			<tbody>
				{#each shown as r (r.c.id)}
					<tr class="border-t {focusIds.has(r.c.id) ? 'bg-amber-500/10' : ''}">
						{#if canEdit}
							<td class="px-2 py-1.5">
								<input
									type="checkbox"
									aria-label="Select"
									checked={selected.has(r.c.id)}
									onchange={(e) =>
										e.currentTarget.checked ? selected.add(r.c.id) : selected.delete(r.c.id)}
								/>
							</td>
						{/if}
						<td class="px-2 py-1.5 font-medium whitespace-nowrap">
							<span
								class="mr-1 inline-block size-2 rounded-full"
								style="background:{SIGNAL_COLORS[r.signal]}"
								title={portSignalLabel(r.signal)}
							></span>{r.c.label ?? ''}
						</td>
						<td class="px-2 py-1.5">
							{r.fromText}
							{#if r.fromArea}<div class="text-xs text-muted-foreground">{r.fromArea}</div>{/if}
						</td>
						<td class="px-2 py-1.5">
							{r.toText}
							{#if r.toArea}<div class="text-xs text-muted-foreground">{r.toArea}</div>{/if}
						</td>
						<td class="px-2 py-1.5">
							{r.c.cableType ?? ''}
							{#if r.c.notes}<div class="text-xs text-muted-foreground">{r.c.notes}</div>{/if}
						</td>
						<td class="px-2 py-1.5 whitespace-nowrap">{formatMeters(r.c.lengthCm)}</td>
						<td class="px-2 py-1.5">
							{#if canEdit}
								<select
									class="h-7 rounded border border-input bg-background px-1 text-xs"
									value={r.c.status}
									onchange={(e) =>
										run(
											updateCablingConnections({
												productionId,
												ids: [r.c.id],
												status: e.currentTarget.value as (typeof CONNECTION_STATUSES)[number]
											})
										)}
								>
									{#each CONNECTION_STATUSES as s (s)}
										<option value={s}>{connectionStatusLabel(s)}</option>
									{/each}
								</select>
							{:else}
								{connectionStatusLabel(r.c.status)}
							{/if}
						</td>
						<td class="px-2 py-1.5 text-right">
							{#if canEdit}
								<Button size="xs" variant="ghost" icon="edit" onclick={() => openEdit(r.c)}
									>Edit</Button
								>
							{/if}
						</td>
					</tr>
				{:else}
					<tr>
						<td colspan="8" class="px-2 py-6 text-center text-muted-foreground">
							{data.connections.length
								? 'No cable matches.'
								: 'No cables yet. Connect ports in Devices or Patch, or add one here.'}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>

	{#if summary.length}
		<section class="grid gap-4 md:grid-cols-2">
			<div class="rounded-lg border p-4">
				<h3 class="mb-2 font-semibold">Cables to pack</h3>
				<table class="w-full text-sm">
					<tbody>
						{#each summary as s (s.cableType + s.lengthCm)}
							<tr class="border-t first:border-0">
								<td class="py-1 pr-2 font-medium">{s.count}×</td>
								<td class="py-1 pr-2">{s.cableType || '—'}</td>
								<td class="py-1 text-right">{formatMeters(s.lengthCm) || '—'}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<div class="rounded-lg border p-4">
				<h3 class="mb-2 font-semibold">Adapters</h3>
				{#if adapters.length}
					<ul class="space-y-1 text-sm">
						{#each adapters as a (a.params[0])}
							<li><span class="font-medium">{a.params[1]}×</span> {a.params[0]}</li>
						{/each}
					</ul>
				{:else}
					<p class="text-sm text-muted-foreground">No adapter needed.</p>
				{/if}
			</div>
		</section>
	{/if}
</div>

<Modal bind:open={editOpen} title={draft.id ? 'Edit cable' : 'New cable'} size="xl">
	<form
		id="cable-form"
		class="space-y-4"
		onsubmit={(e) => {
			e.preventDefault();
			saveDraft();
		}}
	>
		{#each ['a', 'b'] as end (end)}
			{@const devKey = end === 'a' ? 'aDeviceId' : 'bDeviceId'}
			{@const portKey = end === 'a' ? 'aPort' : 'bPort'}
			<fieldset class="grid gap-2 sm:grid-cols-2">
				<legend class="mb-1 text-sm font-medium">{endTitle(end)}</legend>
				<select
					class="h-9 rounded-md border border-input bg-background px-2 text-sm"
					bind:value={draft[devKey]}
					onchange={() => {
						draft[portKey] = '';
					}}
					required
				>
					<option value="" disabled>Device…</option>
					{#each devicesSorted as d (d.id)}
						<option value={d.id}>{d.name}{d.areaId ? ` (${view.areaName(d.areaId)})` : ''}</option>
					{/each}
				</select>
				<select
					class="h-9 rounded-md border border-input bg-background px-2 text-sm"
					bind:value={draft[portKey]}
					onchange={suggest}
					required
				>
					<option value="" disabled>Port…</option>
					{#each portsOf(draft[devKey]) as p (p.name)}
						<option value={p.name}
							>{p.name} · {portSignalLabel(p.signal)}{taken(draft[devKey], p.name)
								? ' ●'
								: ''}</option
						>
					{/each}
				</select>
			</fieldset>
		{/each}
		<div class="grid gap-3 sm:grid-cols-4">
			<label class="space-y-1 text-sm">
				<span class="text-xs text-muted-foreground">No.</span>
				<input
					class="h-9 w-full rounded-md border border-input bg-transparent px-2"
					bind:value={draft.label}
					placeholder="T12"
				/>
			</label>
			<label class="space-y-1 text-sm sm:col-span-2">
				<span class="text-xs text-muted-foreground">Cable</span>
				<input
					class="h-9 w-full rounded-md border border-input bg-transparent px-2"
					list="cabling-cable-types"
					bind:value={draft.cableType}
					oninput={() => (typeTouched = true)}
				/>
				<datalist id="cabling-cable-types">
					{#each usedTypes as t (t)}<option value={t}></option>{/each}
				</datalist>
			</label>
			<label class="space-y-1 text-sm">
				<span class="text-xs text-muted-foreground">Length (m)</span>
				<input
					class="h-9 w-full rounded-md border border-input bg-transparent px-2"
					inputmode="decimal"
					bind:value={draft.length}
					placeholder="10"
				/>
			</label>
		</div>
		<div class="grid gap-3 sm:grid-cols-4">
			<label class="space-y-1 text-sm">
				<span class="text-xs text-muted-foreground">Status</span>
				<select
					class="h-9 w-full rounded-md border border-input bg-background px-2"
					bind:value={draft.status}
				>
					{#each CONNECTION_STATUSES as s (s)}
						<option value={s}>{connectionStatusLabel(s)}</option>
					{/each}
				</select>
			</label>
			<label class="space-y-1 text-sm sm:col-span-3">
				<span class="text-xs text-muted-foreground">Notes</span>
				<input
					class="h-9 w-full rounded-md border border-input bg-transparent px-2"
					bind:value={draft.notes}
					placeholder="Mark open points with ??"
				/>
			</label>
		</div>
		<p class="text-xs text-muted-foreground">● the port already has a cable.</p>
	</form>

	{#snippet footer()}
		{#if draft.id}
			<Button
				variant="destructive"
				icon="delete"
				class="mr-auto"
				onclick={() => remove([draft.id!])}>Delete</Button
			>
		{/if}
		<Button variant="outline" onclick={() => (editOpen = false)}>Cancel</Button>
		<Button type="submit" form="cable-form" icon="save" disabled={busy}>Save</Button>
	{/snippet}
</Modal>
