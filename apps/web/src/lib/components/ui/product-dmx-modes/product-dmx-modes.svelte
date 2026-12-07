<script module lang="ts">
	export type StoredDmxMode = { name: string; channels: number };

	/** One line of the form. */
	export type DmxModeDraft = { key: number; name: string; channels: number | null };

	let nextKey = 0;

	export function dmxModeDraft(mode?: StoredDmxMode): DmxModeDraft {
		return { key: nextKey++, name: mode?.name ?? '', channels: mode?.channels ?? null };
	}

	export function dmxModeDraftsFrom(modes: readonly StoredDmxMode[]): DmxModeDraft[] {
		return modes.map((m) => dmxModeDraft(m));
	}

	/**
	 * The form → what `setProductDmxModes` is sent. A line without a name or a
	 * channel count is not a mode yet.
	 */
	export function dmxModeInputsFrom(drafts: readonly DmxModeDraft[]) {
		return drafts
			.filter((d) => d.name.trim() && d.channels && d.channels > 0)
			.map((d) => ({
				name: d.name.trim(),
				channels: Math.min(512, Math.max(1, Math.round(d.channels ?? 1)))
			}));
	}

	/** Whether the form still says what is stored. Order counts: the first is the default. */
	export function dmxModesUnchanged(
		drafts: readonly DmxModeDraft[],
		stored: readonly StoredDmxMode[]
	) {
		const next = dmxModeInputsFrom(drafts);
		return (
			next.length === stored.length &&
			next.every((m, i) => m.name === stored[i].name && m.channels === stored[i].channels)
		);
	}
</script>

<script lang="ts">
	// A fixture's DMX modes — "6ch", "Extended 16ch" — as the manual lists them.
	// Per product, like the panel: every unit of a model speaks the same modes.
	// Controlled: the surrounding product form saves it with everything else.
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';

	type Props = {
		rows: DmxModeDraft[];
		disabled?: boolean;
		idPrefix?: string;
	};

	let { rows = $bindable([]), disabled = false, idPrefix = 'dmx-modes' }: Props = $props();

	function addRow() {
		rows.push(dmxModeDraft());
	}

	function removeRow(key: number) {
		rows = rows.filter((r) => r.key !== key);
	}

	/** Moves a mode to the top: the first is the one a plan starts with. */
	function makeFirst(key: number) {
		const row = rows.find((r) => r.key === key);
		if (!row) return;
		rows = [row, ...rows.filter((r) => r.key !== key)];
	}
</script>

<div class="space-y-2">
	{#if rows.length === 0}
		<p class="text-sm text-muted-foreground">No DMX modes recorded for this fixture yet.</p>
	{/if}
	{#each rows as r, i (r.key)}
		<div class="flex items-center gap-2">
			<Input
				id="{idPrefix}-name-{r.key}"
				aria-label="Mode"
				class="min-w-0 flex-1"
				placeholder="Mode, e.g. 6ch"
				{disabled}
				bind:value={r.name}
			/>
			<Input
				id="{idPrefix}-channels-{r.key}"
				type="number"
				min="1"
				max="512"
				aria-label="Channels"
				class="w-24 shrink-0 text-right tabular-nums"
				placeholder="Channels"
				{disabled}
				bind:value={r.channels}
			/>
			<span class="w-16 shrink-0 text-xs text-muted-foreground">channels</span>
			{#if i === 0}
				<span class="w-20 shrink-0 text-xs text-muted-foreground">default</span>
			{:else}
				<Button
					variant="ghost"
					size="sm"
					class="w-20 shrink-0 text-xs"
					title="Make this the mode a plan starts with"
					{disabled}
					onclick={() => makeFirst(r.key)}>Make default</Button
				>
			{/if}
			<Button
				icon="close"
				variant="ghost"
				size="icon"
				class="shrink-0"
				aria-label="Remove"
				{disabled}
				onclick={() => removeRow(r.key)}
			/>
		</div>
	{/each}
	{#if !disabled}
		<Button icon="add" variant="outline" size="sm" onclick={addRow}>Add DMX mode</Button>
	{/if}
</div>
