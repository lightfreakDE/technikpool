<script lang="ts">
	// The network: every device with a network port or an address, what it is
	// plugged into, and its IP — sorted by address so a clash stands out.
	import { toast } from 'svelte-sonner';
	import { getErrorMessage } from '#lib/utils.js';
	import { naturalCompare } from '#lib/sort.js';
	import { updateCablingDevices } from '#lib/remote/cabling.remote.js';
	import { endText, otherEnd, type View } from './cabling-view.js';

	let { view }: { view: View } = $props();

	let canEdit = $derived(view.data.canEdit);
	let duplicates = $derived(
		new Set(
			view.analysis.issues.filter((i) => i.code === 'ip_duplicate').map((i) => String(i.params[0]))
		)
	);
	let rows = $derived(
		view.data.devices
			.filter((d) => d.ip || d.ports.some((p) => p.signal === 'ethernet' || p.signal === 'aes50'))
			.map((d) => ({
				device: d,
				links: d.ports
					.filter((p) => p.signal === 'ethernet' || p.signal === 'aes50')
					.map((p) => ({ port: p, far: otherEnd(view, d.id, p.name) }))
					.filter((l) => l.far)
			}))
			.sort((a, b) => {
				const ka = a.device.ip
					? a.device.ip
							.split('.')
							.map((n) => n.padStart(3, '0'))
							.join('.')
					: '~';
				const kb = b.device.ip
					? b.device.ip
							.split('.')
							.map((n) => n.padStart(3, '0'))
							.join('.')
					: '~';
				return naturalCompare(ka, kb) || naturalCompare(a.device.name, b.device.name);
			})
	);

	async function setIp(id: string, ip: string) {
		try {
			await updateCablingDevices({ ids: [id], ip });
		} catch (err) {
			toast.error(getErrorMessage(err));
		}
	}
</script>

{#if rows.length}
	<div class="overflow-x-auto rounded-lg border">
		<table class="w-full text-sm">
			<thead class="bg-muted/40 text-left text-xs text-muted-foreground">
				<tr>
					<th class="px-2 py-2 font-medium">IP address</th>
					<th class="px-2 py-2 font-medium">Device</th>
					<th class="px-2 py-2 font-medium">Area</th>
					<th class="px-2 py-2 font-medium">Plugged into</th>
				</tr>
			</thead>
			<tbody>
				{#each rows as r (r.device.id)}
					<tr class="border-t align-top">
						<td class="px-2 py-1.5">
							<input
								class="h-7 w-36 rounded border bg-transparent px-1 font-mono {r.device.ip &&
								duplicates.has(r.device.ip.trim())
									? 'border-destructive text-destructive'
									: 'border-input'}"
								value={r.device.ip ?? ''}
								placeholder="—"
								disabled={!canEdit}
								onchange={(e) => setIp(r.device.id, e.currentTarget.value)}
							/>
						</td>
						<td class="px-2 py-1.5">
							<span class="font-medium">{r.device.name}</span>
							<div class="text-xs text-muted-foreground">{r.device.productName}</div>
						</td>
						<td class="px-2 py-1.5">{view.areaName(r.device.areaId)}</td>
						<td class="px-2 py-1.5">
							{#each r.links as l (l.port.name)}
								<div>
									<span class="text-muted-foreground">{l.port.name} →</span>
									{endText(view, l.far!.deviceId, l.far!.port)}
								</div>
							{:else}
								<span class="text-muted-foreground">—</span>
							{/each}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{:else}
	<p class="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
		No device in the plan has a network port or an IP address.
	</p>
{/if}
