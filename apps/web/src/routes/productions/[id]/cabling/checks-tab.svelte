<script lang="ts">
	import { cablingIssueText } from '#lib/cabling-issues.svelte.js';
	import type { Issue } from '#lib/cabling.js';
	import type { Focus, View } from './cabling-view.js';

	let { view, onshow }: { view: View; onshow: (f: Focus) => void } = $props();

	let issues = $derived(view.analysis.issues);
	function levelClass(i: Issue) {
		return i.level === 'error'
			? 'border-destructive/40 bg-destructive/5'
			: i.level === 'warn'
				? 'border-amber-500/40 bg-amber-500/5'
				: 'bg-muted/30';
	}
	function levelLabel(i: Issue) {
		return i.level === 'error' ? 'Error' : i.level === 'warn' ? 'Warning' : 'Note';
	}
</script>

{#if issues.length === 0}
	<p class="rounded-lg border px-4 py-8 text-center text-sm text-muted-foreground">
		Nothing to report — every cable fits, every fixture has an address.
	</p>
{:else}
	<ul class="space-y-2">
		{#each issues as issue, i (i)}
			<li class="flex items-start gap-3 rounded-lg border px-3 py-2 text-sm {levelClass(issue)}">
				<span class="w-16 shrink-0 text-xs font-semibold uppercase">{levelLabel(issue)}</span>
				<span class="min-w-0 flex-1">{cablingIssueText(issue)}</span>
				<button
					type="button"
					class="shrink-0 text-xs underline-offset-2 hover:underline"
					onclick={() => onshow(issue.ref)}>Show</button
				>
			</li>
		{/each}
	</ul>
{/if}
