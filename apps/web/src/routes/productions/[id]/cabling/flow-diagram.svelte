<script lang="ts">
	// The signal flow as a drawing: sources left, targets right, every cable a
	// line in its signal's colour. Layout in #lib/cabling.ts (`flowLayout`).
	import { SIGNAL_COLORS, flowLayout, type FlowGroup } from '#lib/cabling.js';
	import type { View } from './cabling-view.js';

	let { view, group, fit = false }: { view: View; group: FlowGroup; fit?: boolean } = $props();

	let layout = $derived(flowLayout(view.plan, group, (id) => (id ? view.areaName(id) : '')));

	function short(s: string) {
		return s.length > 18 ? `${s.slice(0, 17)}…` : s;
	}
	function subtitle(deviceId: string) {
		const d = view.byId.get(deviceId)!;
		const fx = view.analysis.dmx.fixtures.get(deviceId);
		return [
			d.areaId ? view.areaName(d.areaId) : '',
			d.ip ?? '',
			fx?.universe ? `DMX ${fx.universe}.${fx.address ?? '?'}` : ''
		]
			.filter(Boolean)
			.join(' · ');
	}
</script>

{#if layout}
	<svg
		xmlns="http://www.w3.org/2000/svg"
		viewBox="0 0 {layout.width} {layout.height}"
		width={fit ? '100%' : layout.width}
		height={fit ? undefined : layout.height}
		font-size="11"
		class="text-foreground {fit ? 'h-auto max-h-[250mm]' : 'max-w-none'}"
	>
		{#each layout.edges as e (e.connectionId)}
			<path
				d={e.d}
				fill="none"
				stroke={e.color}
				stroke-width="1.6"
				opacity="0.85"
				stroke-linejoin="round"
			/>
			{#if e.label}
				<rect
					x={e.lx - 18}
					y={e.ly - 7}
					width="36"
					height="13"
					rx="3"
					class="fill-background"
					stroke={e.color}
					stroke-width="0.8"
				/>
				<text x={e.lx} y={e.ly + 3} text-anchor="middle" font-size="9" class="fill-foreground"
					>{e.label}</text
				>
			{/if}
		{/each}
		{#each layout.nodes as n (n.deviceId)}
			{@const d = view.byId.get(n.deviceId)!}
			<g>
				<rect x={n.x} y={n.y} width={n.w} height={n.h} rx="6" class="fill-card stroke-border" />
				<rect x={n.x} y={n.y} width={n.w} height={layout.head - 6} rx="6" class="fill-muted" />
				<text x={n.x + 10} y={n.y + 13} font-weight="600" font-size="12" class="fill-foreground"
					>{d.name}</text
				>
				<text x={n.x + 10} y={n.y + 25} font-size="10" class="fill-muted-foreground"
					>{subtitle(d.id)}</text
				>
				{#each n.left as p, i (p.name)}
					{@const y = n.y + layout.head + i * layout.row + layout.row / 2}
					<circle cx={n.x} cy={y} r="3" fill={SIGNAL_COLORS[p.signal]} />
					<text x={n.x + 8} y={y + 3.5} font-size="10" class="fill-foreground"
						>{p.name}{#if d.portLabels[p.name]}<tspan class="fill-muted-foreground">
								{short(d.portLabels[p.name])}</tspan
							>{/if}</text
					>
				{/each}
				{#each n.right as p, i (p.name)}
					{@const y = n.y + layout.head + i * layout.row + layout.row / 2}
					<circle cx={n.x + n.w} cy={y} r="3" fill={SIGNAL_COLORS[p.signal]} />
					<text
						x={n.x + n.w - 8}
						y={y + 3.5}
						font-size="10"
						text-anchor="end"
						class="fill-foreground"
						>{#if d.portLabels[p.name]}<tspan class="fill-muted-foreground"
								>{short(d.portLabels[p.name])}
							</tspan>{/if}{p.name}</text
					>
				{/each}
			</g>
		{/each}
	</svg>
{/if}
