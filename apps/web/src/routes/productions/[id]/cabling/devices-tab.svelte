<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { SvelteSet } from 'svelte/reactivity';
	import { tick } from 'svelte';
	import { getErrorMessage, plural } from '#lib/utils.js';
	import { naturalCompare } from '#lib/sort.js';
	import { confirmAction } from '#lib/confirm.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { ProductThumb } from '#lib/components/ui/product-thumb/index.js';
	import {
		addCablingDevices,
		deleteCablingArea,
		deleteCablingDevices,
		moveCablingArea,
		moveCablingDevice,
		saveCablingArea,
		searchCablingProducts,
		updateCablingDevices
	} from '#lib/remote/cabling.remote.js';
	import PortTable from './port-table.svelte';
	import type { CablingDeviceView, Focus, View } from './cabling-view.js';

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

	// ── Areas ────────────────────────────────────────────────────────────
	let newArea = $state('');
	async function addArea() {
		if (!newArea.trim()) return;
		await run(saveCablingArea({ productionId, id: null, name: newArea }));
		newArea = '';
	}
	function renameArea(id: string, name: string) {
		if (!name.trim() || data.areas.find((a) => a.id === id)?.name === name.trim()) return;
		run(saveCablingArea({ productionId, id, name }));
	}
	async function removeArea(id: string, name: string) {
		const ok = await confirmAction({
			title: `Delete area ${name}?`,
			description: 'Its devices stay in the plan, without an area.',
			confirmLabel: 'Delete',
			destructive: true
		});
		if (ok) run(deleteCablingArea(id));
	}

	// ── Adding ───────────────────────────────────────────────────────────
	let addOpen = $state<'bookings' | 'catalogue' | null>(null);
	let intoArea = $state<string>('');
	const pickedItems = new SvelteSet<string>();
	async function addBooked() {
		const items = [...pickedItems];
		if (!items.length) return;
		await run(
			addCablingDevices({
				productionId,
				devices: items.map((productionItemId) => ({
					productionItemId,
					areaId: intoArea || null
				}))
			})
		);
		pickedItems.clear();
	}

	let productSearch = $state('');
	let productQuery = $derived(
		productSearch.trim().length >= 2 ? searchCablingProducts(productSearch.trim()) : null
	);
	let products = $derived(productQuery?.current ?? []);
	let productCount = $state(1);
	async function addProduct(productId: string) {
		const n = Math.max(1, Math.min(200, Math.floor(productCount) || 1));
		await run(
			addCablingDevices({
				productionId,
				devices: Array.from({ length: n }, () => ({ productId, areaId: intoArea || null }))
			})
		);
	}

	// ── List ─────────────────────────────────────────────────────────────
	let search = $state('');
	const expanded = new SvelteSet<string>();
	const selected = new SvelteSet<string>();
	let focusIds = $derived(new Set(focus?.kind === 'device' ? focus.ids : []));

	let groups = $derived.by(() => {
		const q = search.trim().toLowerCase();
		const match = (d: CablingDeviceView) =>
			!q ||
			[d.name, d.productName, d.manufacturer, d.unitLabel, d.ip]
				.filter(Boolean)
				.some((s) => s!.toLowerCase().includes(q));
		const out = data.areas.map((a) => ({
			id: a.id as string | null,
			name: a.name,
			devices: data.devices.filter((d) => d.areaId === a.id && match(d))
		}));
		const loose = data.devices.filter((d) => !d.areaId && match(d));
		if (loose.length) out.push({ id: null, name: view.areaName(null), devices: loose });
		return out;
	});

	$effect(() => {
		const ids = focus?.kind === 'device' ? focus.ids : [];
		if (!ids.length) return;
		for (const id of ids.slice(0, 3)) expanded.add(id);
		tick().then(() =>
			document.getElementById(`device-${ids[0]}`)?.scrollIntoView({ block: 'center' })
		);
	});

	function connectedCount(d: CablingDeviceView) {
		return d.ports.filter((p) => view.analysis.portUse.has(`${d.id}\u0000${p.name}`)).length;
	}

	function update(ids: string[], change: Omit<Parameters<typeof updateCablingDevices>[0], 'ids'>) {
		return run(updateCablingDevices({ ids, ...change }));
	}

	function intOrNull(value: string): number | null {
		const n = Number(value);
		return value.trim() && Number.isInteger(n) && n > 0 ? n : null;
	}

	async function remove(ids: string[]) {
		const cables = data.connections.filter(
			(c) => ids.includes(c.aDeviceId) || ids.includes(c.bDeviceId)
		).length;
		const ok = await confirmAction({
			title: plural(ids.length, [
				'Remove this device from the plan?',
				'Remove # devices from the plan?'
			]),
			description: cables
				? plural(cables, ['Its one cable goes too.', 'Their # cables go too.'])
				: undefined,
			confirmLabel: 'Remove',
			destructive: true
		});
		if (!ok) return;
		await run(deleteCablingDevices(ids));
		for (const id of ids) selected.delete(id);
	}

	let fixtures = $derived(
		data.devices.filter((d) => d.footprint > 0).sort((a, b) => naturalCompare(a.name, b.name))
	);
	let dmx = $derived(view.analysis.dmx.fixtures);
</script>

<div class="space-y-6">
	<!-- Areas -->
	<section class="space-y-2">
		<h2 class="text-lg font-semibold">Areas</h2>
		<div class="flex flex-wrap items-center gap-2">
			{#each data.areas as a, i (a.id)}
				<div class="flex items-center gap-1 rounded-md border bg-card px-1 py-0.5">
					{#if canEdit}
						<input
							class="h-7 w-32 rounded bg-transparent px-1 text-sm"
							value={a.name}
							onchange={(e) => renameArea(a.id, e.currentTarget.value)}
						/>
						<button
							type="button"
							class="px-1 text-muted-foreground hover:text-foreground disabled:opacity-30"
							disabled={i === 0 || busy}
							title="Move left"
							aria-label="Move left"
							onclick={() => run(moveCablingArea({ id: a.id, direction: -1 }))}>‹</button
						>
						<button
							type="button"
							class="px-1 text-muted-foreground hover:text-foreground disabled:opacity-30"
							disabled={i === data.areas.length - 1 || busy}
							title="Move right"
							aria-label="Move right"
							onclick={() => run(moveCablingArea({ id: a.id, direction: 1 }))}>›</button
						>
						<button
							type="button"
							class="px-1 text-muted-foreground hover:text-destructive"
							title="Delete area"
							aria-label="Delete area"
							onclick={() => removeArea(a.id, a.name)}>×</button
						>
					{:else}
						<span class="px-2 text-sm">{a.name}</span>
					{/if}
				</div>
			{/each}
			{#if canEdit}
				<form
					class="flex items-center gap-1"
					onsubmit={(e) => {
						e.preventDefault();
						addArea();
					}}
				>
					<input
						class="h-8 w-40 rounded-md border border-input bg-transparent px-2 text-sm"
						placeholder="New area, e.g. FOH"
						bind:value={newArea}
					/>
					<Button type="submit" size="sm" variant="outline" icon="add" disabled={busy}>Add</Button>
				</form>
			{:else if !data.areas.length}
				<span class="text-sm text-muted-foreground">No areas yet.</span>
			{/if}
		</div>
	</section>

	<!-- Adding devices -->
	{#if canEdit}
		<section class="space-y-3 rounded-lg border p-4">
			<div class="flex flex-wrap items-center gap-2">
				<Button
					size="sm"
					variant={addOpen === 'bookings' ? 'default' : 'outline'}
					onclick={() => (addOpen = addOpen === 'bookings' ? null : 'bookings')}
				>
					From booked equipment
					{#if data.unplanned.length}
						<span class="ml-1 rounded-full bg-muted px-1.5 text-xs text-muted-foreground"
							>{data.unplanned.length}</span
						>
					{/if}
				</Button>
				<Button
					size="sm"
					variant={addOpen === 'catalogue' ? 'default' : 'outline'}
					onclick={() => (addOpen = addOpen === 'catalogue' ? null : 'catalogue')}
					>From the catalogue</Button
				>
				{#if addOpen}
					<label class="ml-auto flex items-center gap-2 text-sm">
						Into area
						<select
							class="h-8 rounded-md border border-input bg-background px-2 text-sm"
							bind:value={intoArea}
						>
							<option value="">No area</option>
							{#each data.areas as a (a.id)}
								<option value={a.id}>{a.name}</option>
							{/each}
						</select>
					</label>
				{/if}
			</div>

			{#if addOpen === 'bookings'}
				{#if data.unplanned.length === 0}
					<p class="text-sm text-muted-foreground">
						Every booked unit with connectors on its panel is in the plan. Units without connectors
						(cables, cases) are not offered.
					</p>
				{:else}
					<div class="flex flex-wrap items-center gap-2 text-sm">
						<button
							type="button"
							class="underline-offset-2 hover:underline"
							onclick={() => {
								if (pickedItems.size === data.unplanned.length) pickedItems.clear();
								else for (const u of data.unplanned) pickedItems.add(u.itemId);
							}}
						>
							{pickedItems.size === data.unplanned.length ? 'Select none' : 'Select all'}
						</button>
						<span class="text-muted-foreground">{pickedItems.size} selected</span>
						<Button
							size="sm"
							icon="add"
							class="ml-auto"
							disabled={!pickedItems.size || busy}
							onclick={addBooked}>Add to plan</Button
						>
					</div>
					<ul class="grid max-h-72 gap-1 overflow-auto sm:grid-cols-2 lg:grid-cols-3">
						{#each data.unplanned as u (u.itemId)}
							<li>
								<label
									class="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm hover:bg-muted"
								>
									<input
										type="checkbox"
										checked={pickedItems.has(u.itemId)}
										onchange={(e) =>
											e.currentTarget.checked
												? pickedItems.add(u.itemId)
												: pickedItems.delete(u.itemId)}
									/>
									<span class="min-w-0 flex-1 truncate">
										{u.productName}
										{#if u.manufacturer}<span class="text-muted-foreground">
												· {u.manufacturer}</span
											>{/if}
									</span>
									<span class="text-xs text-muted-foreground">{u.unitLabel}</span>
								</label>
							</li>
						{/each}
					</ul>
				{/if}
			{:else if addOpen === 'catalogue'}
				<p class="text-sm text-muted-foreground">
					For what is not booked — the venue's desk, a borrowed laptop. Only products with
					connectors on their panel are found.
				</p>
				<div class="flex flex-wrap items-center gap-2">
					<input
						class="h-8 min-w-60 flex-1 rounded-md border border-input bg-transparent px-2 text-sm"
						placeholder="Search products…"
						bind:value={productSearch}
					/>
					<label class="flex items-center gap-1 text-sm">
						Count
						<input
							type="number"
							min="1"
							max="200"
							class="h-8 w-16 rounded-md border border-input bg-transparent px-2 text-sm"
							bind:value={productCount}
						/>
					</label>
				</div>
				{#if productQuery && !productQuery.ready}
					<p class="text-sm text-muted-foreground">Searching…</p>
				{:else if productQuery && products.length === 0}
					<p class="text-sm text-muted-foreground">No product with connectors matches.</p>
				{/if}
				<ul class="grid gap-1 sm:grid-cols-2">
					{#each products as p (p.id)}
						<li>
							<button
								type="button"
								class="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-muted"
								disabled={busy}
								onclick={() => addProduct(p.id)}
							>
								<ProductThumb path={p.imagePath} alt={p.name} size={24} />
								<span class="min-w-0 flex-1 truncate"
									>{p.name}
									{#if p.manufacturer}<span class="text-muted-foreground">
											· {p.manufacturer}</span
										>{/if}</span
								>
								<span class="text-xs text-muted-foreground">+ {productCount}</span>
							</button>
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	{/if}

	<!-- Devices -->
	<section class="space-y-3">
		<div class="flex flex-wrap items-center gap-2">
			<h2 class="text-lg font-semibold">Devices</h2>
			<input
				class="ml-auto h-8 w-56 rounded-md border border-input bg-transparent px-2 text-sm"
				placeholder="Search…"
				bind:value={search}
			/>
		</div>

		{#if canEdit && selected.size}
			<div
				class="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm"
			>
				<span>{selected.size} selected</span>
				<select
					class="h-8 rounded-md border border-input bg-background px-2 text-sm"
					onchange={(e) => {
						const v = e.currentTarget.value;
						e.currentTarget.value = '';
						if (v) update([...selected], { areaId: v === '-' ? null : v });
					}}
				>
					<option value="">Move to area…</option>
					<option value="-">No area</option>
					{#each data.areas as a (a.id)}
						<option value={a.id}>{a.name}</option>
					{/each}
				</select>
				<Button size="sm" variant="destructive" icon="delete" onclick={() => remove([...selected])}
					>Remove</Button
				>
				<button
					type="button"
					class="ml-auto underline-offset-2 hover:underline"
					onclick={() => selected.clear()}>Clear selection</button
				>
			</div>
		{/if}

		{#if data.devices.length === 0}
			<p
				class="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground"
			>
				No devices in the plan yet. Add them from the booked equipment or the catalogue.
			</p>
		{/if}

		{#each groups as g (g.id ?? '-')}
			{#if g.devices.length}
				<div class="space-y-1">
					<h3 class="text-sm font-semibold text-muted-foreground">
						{g.name} <span class="font-normal">({g.devices.length})</span>
					</h3>
					<ul class="divide-y rounded-lg border">
						{#each g.devices as d, i (d.id)}
							{@const fx = dmx.get(d.id)}
							{@const open = expanded.has(d.id)}
							<li
								id="device-{d.id}"
								class="px-3 py-2 {focusIds.has(d.id) ? 'bg-amber-500/10' : ''}"
							>
								<div class="flex flex-wrap items-center gap-2">
									{#if canEdit}
										<input
											type="checkbox"
											aria-label="Select"
											checked={selected.has(d.id)}
											onchange={(e) =>
												e.currentTarget.checked ? selected.add(d.id) : selected.delete(d.id)}
										/>
									{/if}
									<button
										type="button"
										class="w-5 text-muted-foreground"
										aria-expanded={open}
										aria-label="Details"
										onclick={() => (open ? expanded.delete(d.id) : expanded.add(d.id))}
										>{open ? '▾' : '▸'}</button
									>
									<ProductThumb path={d.imagePath} alt={d.productName} size={28} />
									<div class="min-w-0 flex-1">
										<div class="font-medium">{d.name}</div>
										<div class="truncate text-xs text-muted-foreground">
											{d.productName}{d.manufacturer ? ` · ${d.manufacturer}` : ''}
											{#if d.unitLabel}· {d.unitLabel}{/if}
										</div>
									</div>
									{#if fx}
										<span
											class="rounded bg-red-500/10 px-1.5 py-0.5 text-xs text-red-700 dark:text-red-400"
										>
											DMX {fx.universe ?? '?'}.{fx.address ?? '?'}
											· {d.footprint} ch
										</span>
									{/if}
									{#if d.ip}<span class="text-xs text-muted-foreground">{d.ip}</span>{/if}
									<span class="text-xs text-muted-foreground"
										>{connectedCount(d)}/{d.ports.length} ports</span
									>
									{#if canEdit}
										<button
											type="button"
											class="px-1 text-muted-foreground hover:text-foreground disabled:opacity-30"
											title="Move up"
											aria-label="Move up"
											disabled={i === 0 || busy}
											onclick={() => run(moveCablingDevice({ id: d.id, direction: -1 }))}>↑</button
										>
										<button
											type="button"
											class="px-1 text-muted-foreground hover:text-foreground disabled:opacity-30"
											title="Move down"
											aria-label="Move down"
											disabled={i === g.devices.length - 1 || busy}
											onclick={() => run(moveCablingDevice({ id: d.id, direction: 1 }))}>↓</button
										>
									{/if}
								</div>

								{#if open}
									<div class="mt-3 space-y-4 pl-7">
										<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
											<label class="space-y-1 text-sm">
												<span class="text-xs text-muted-foreground">Name</span>
												<input
													class="h-8 w-full rounded-md border border-input bg-transparent px-2"
													value={d.name}
													disabled={!canEdit}
													onchange={(e) =>
														e.currentTarget.value.trim() &&
														update([d.id], { name: e.currentTarget.value })}
												/>
											</label>
											<label class="space-y-1 text-sm">
												<span class="text-xs text-muted-foreground">Area</span>
												<select
													class="h-8 w-full rounded-md border border-input bg-background px-2"
													value={d.areaId ?? ''}
													disabled={!canEdit}
													onchange={(e) =>
														update([d.id], { areaId: e.currentTarget.value || null })}
												>
													<option value="">No area</option>
													{#each data.areas as a (a.id)}
														<option value={a.id}>{a.name}</option>
													{/each}
												</select>
											</label>
											<label class="space-y-1 text-sm">
												<span class="text-xs text-muted-foreground">IP address</span>
												<input
													class="h-8 w-full rounded-md border border-input bg-transparent px-2"
													value={d.ip ?? ''}
													placeholder="192.168.1.10"
													disabled={!canEdit}
													onchange={(e) => update([d.id], { ip: e.currentTarget.value })}
												/>
											</label>
											<label class="space-y-1 text-sm">
												<span class="text-xs text-muted-foreground">Notes</span>
												<input
													class="h-8 w-full rounded-md border border-input bg-transparent px-2"
													value={d.notes ?? ''}
													placeholder="Mark open points with ??"
													disabled={!canEdit}
													onchange={(e) => update([d.id], { notes: e.currentTarget.value })}
												/>
											</label>
										</div>

										{#if d.dmxModes.length || d.footprint || d.ports.some((p) => p.signal === 'dmx')}
											<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
												{#if d.dmxModes.length}
													<label class="space-y-1 text-sm">
														<span class="text-xs text-muted-foreground">DMX mode</span>
														<select
															class="h-8 w-full rounded-md border border-input bg-background px-2"
															value={d.dmxModeId === d.dmxModes[0].id ? '' : (d.dmxModeId ?? '')}
															disabled={!canEdit}
															onchange={(e) =>
																update([d.id], {
																	dmxModeId: e.currentTarget.value || null,
																	dmxChannels: null
																})}
														>
															<option value=""
																>{d.dmxModes[0].name} ({d.dmxModes[0].channels})</option
															>
															{#each d.dmxModes.slice(1) as m (m.id)}
																<option value={m.id}>{m.name} ({m.channels})</option>
															{/each}
														</select>
													</label>
												{/if}
												<label class="space-y-1 text-sm">
													<span class="text-xs text-muted-foreground">Channels</span>
													<input
														type="number"
														min="1"
														max="512"
														class="h-8 w-full rounded-md border border-input bg-transparent px-2"
														value={d.dmxChannels ?? ''}
														placeholder={String(d.footprint || '—')}
														disabled={!canEdit}
														onchange={(e) =>
															update([d.id], { dmxChannels: intOrNull(e.currentTarget.value) })}
													/>
												</label>
												<label class="space-y-1 text-sm">
													<span class="text-xs text-muted-foreground">Address (pinned)</span>
													<input
														type="number"
														min="1"
														max="512"
														class="h-8 w-full rounded-md border border-input bg-transparent px-2"
														value={d.dmxAddress ?? ''}
														placeholder={fx?.address ? String(fx.address) : ''}
														disabled={!canEdit || !!d.dmxLinkId}
														onchange={(e) =>
															update([d.id], { dmxAddress: intOrNull(e.currentTarget.value) })}
													/>
												</label>
												<label class="space-y-1 text-sm">
													<span class="text-xs text-muted-foreground">Universe (by hand)</span>
													<input
														type="number"
														min="1"
														class="h-8 w-full rounded-md border border-input bg-transparent px-2"
														value={d.dmxUniverse ?? ''}
														placeholder={fx?.via === 'cable' ? String(fx.universe) : ''}
														disabled={!canEdit}
														onchange={(e) =>
															update([d.id], { dmxUniverse: intOrNull(e.currentTarget.value) })}
													/>
												</label>
												<label class="space-y-1 text-sm">
													<span class="text-xs text-muted-foreground">Same address as</span>
													<select
														class="h-8 w-full rounded-md border border-input bg-background px-2"
														value={d.dmxLinkId ?? ''}
														disabled={!canEdit}
														onchange={(e) =>
															update([d.id], { dmxLinkId: e.currentTarget.value || null })}
													>
														<option value="">— its own —</option>
														{#each fixtures.filter((f) => f.id !== d.id && !f.dmxLinkId) as f (f.id)}
															<option value={f.id}>{f.name}</option>
														{/each}
													</select>
												</label>
											</div>
										{/if}

										{#if d.ports.length}
											<PortTable {view} device={d} {productionId} />
										{:else}
											<p class="text-sm text-muted-foreground">
												This product has no connectors on its panel.
											</p>
										{/if}

										{#if canEdit}
											<div class="flex justify-end">
												<Button
													size="sm"
													variant="destructive"
													icon="delete"
													onclick={() => remove([d.id])}>Remove from plan</Button
												>
											</div>
										{/if}
									</div>
								{/if}
							</li>
						{/each}
					</ul>
				</div>
			{/if}
		{/each}
	</section>
</div>
