<script lang="ts">
	// Picks the far end of a cable: the free ports that fit, searched by device,
	// area, port or what sits on it. Opens focused, Enter takes the highlighted
	// one, Escape gives up — wiring a stagebox is forty of these in a row.
	import { searchMatcher } from '#lib/search.js';
	import { SIGNAL_COLORS } from '#lib/cabling.js';
	import type { Candidate } from './cabling-view.js';
	import { onMount } from 'svelte';

	let {
		candidates,
		onpick,
		oncancel
	}: {
		candidates: Candidate[];
		onpick: (c: Candidate) => void;
		oncancel: () => void;
	} = $props();

	let query = $state('');
	let index = $state(0);
	let input: HTMLInputElement | undefined = $state();
	let shown = $derived.by(() => {
		const match = searchMatcher(query);
		return candidates.filter((c) => match(c.device, c.port, c.area, c.label)).slice(0, 60);
	});

	onMount(() => input?.focus());

	function onkeydown(e: KeyboardEvent) {
		if (e.key === 'ArrowDown') {
			index = Math.min(index + 1, shown.length - 1);
			e.preventDefault();
		} else if (e.key === 'ArrowUp') {
			index = Math.max(index - 1, 0);
			e.preventDefault();
		} else if (e.key === 'Enter') {
			if (shown[index]) onpick(shown[index]);
			e.preventDefault();
		} else if (e.key === 'Escape') {
			oncancel();
			e.preventDefault();
		}
	}
</script>

<div class="relative">
	<input
		bind:this={input}
		bind:value={query}
		oninput={() => (index = 0)}
		{onkeydown}
		onblur={() => setTimeout(oncancel, 150)}
		placeholder="Device or port…"
		class="h-8 w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
	/>
	<ul
		class="absolute top-full left-0 z-40 mt-1 max-h-72 w-full min-w-64 overflow-auto rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md"
	>
		{#each shown as c, i (c.key)}
			<li>
				<button
					type="button"
					class="flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left {i === index
						? 'bg-accent'
						: 'hover:bg-accent/60'}"
					onmousedown={(e) => {
						e.preventDefault();
						onpick(c);
					}}
				>
					<span class="size-2 shrink-0 rounded-full" style="background:{SIGNAL_COLORS[c.signal]}"
					></span>
					<span class="min-w-0 flex-1 truncate">
						<span class="font-medium">{c.device}</span> · {c.port}
						{#if c.label}<span class="text-muted-foreground"> — {c.label}</span>{/if}
					</span>
					{#if c.adapter}<span class="text-xs text-amber-600">Adapter</span>{/if}
					{#if c.area}<span class="text-xs text-muted-foreground">{c.area}</span>{/if}
				</button>
			</li>
		{:else}
			<li class="px-2 py-1 text-muted-foreground">No free port fits.</li>
		{/each}
	</ul>
</div>
