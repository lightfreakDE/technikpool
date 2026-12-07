import type { DmxAlign, Issue, ConnectionStatus, FlowGroup } from '#lib/cabling.js';
import type { PortSignal } from '#lib/ports.js';
import { portSignalLabel } from '#lib/port-signals.svelte.js';

// The words for the cabling plan's findings and choices (#lib/cabling.ts),
// in a `.svelte.ts` so wuchale extracts them. Values come by position.

export function cablingIssueText(issue: Issue): string {
	const [p0, p1, p2, p3, p4] = issue.params.map((p) => String(p));
	const cable = p0 ? ` [${p0}]` : '';
	switch (issue.code) {
		case 'device_missing':
			return `A cable points at a device that is no longer in the plan${cable}`;
		case 'port_missing':
			return `Port no longer exists: ${p0} · ${p1}`;
		case 'signal_mismatch':
			return `Signals do not match: ${portSignalLabel(p1 as PortSignal)} (${p2}) to ${portSignalLabel(p3 as PortSignal)} (${p4})${cable}`;
		case 'out_to_out':
			return `Output to output: ${p1} ↔ ${p2}${cable}`;
		case 'in_to_in':
			return `Input to input: ${p1} ↔ ${p2}${cable}`;
		case 'adapter_needed':
			return `Adapter needed: ${p0} — ${p1}× (${p2})`;
		case 'cable_type_missing':
			return `No cable type: ${p1} → ${p2}${cable}`;
		case 'length_missing':
			return `No length on ${p0} of ${p1} cables — the packing summary can only count them by type.`;
		case 'port_double':
			return `Port used more than once: ${p0} · ${p1} (${p2} cables)`;
		case 'dmx_two_lines':
			return `On two DMX lines: ${p0} (universe ${p1} and ${p2})`;
		case 'dmx_manual_mismatch':
			return `Universe entered by hand differs: ${p0} is set to ${p1}, the cable brings ${p2}`;
		case 'dmx_no_universe':
			return `No DMX universe: ${p0} is not on any DMX line`;
		case 'dmx_beyond_512':
			return `Address does not fit: ${p0} at ${p1} with ${p2} channels would end at ${p4} in universe ${p3}`;
		case 'dmx_full':
			return `Universe ${p0} is full: ${p1} needs ${p2} channels, only ${p3} are free`;
		case 'dmx_full_fragmented':
			return `Universe ${p0}: ${p1} needs ${p2} channels — ${p3} are free, but not in one block`;
		case 'dmx_overlap':
			return `DMX overlap in universe ${p0}: ${p1} (${p2}) and ${p3} (${p4})`;
		case 'dmx_nearly_full':
			return `Universe ${p0} is ${p1} % full`;
		case 'dmx_link_universe':
			return `Shared address on another universe: ${p0} follows ${p1} but is on universe ${p2} instead of ${p3}`;
		case 'dmx_link_footprint':
			return `Shared address with other channel count: ${p0} follows ${p1} but has ${p2} channels instead of ${p3}`;
		case 'ip_invalid':
			return `Invalid IP address: ${p0} (${p1})`;
		case 'ip_duplicate':
			return `IP address used twice: ${p0} — ${p1}`;
		case 'no_area':
			return Number(p1) > 0 ? `No area: ${p0} and ${p1} more` : `No area: ${p0}`;
		case 'open_point':
			return p0 ? `Open: ${p0} — ${p1}` : `Open: ${p1}`;
		default: {
			const never: never = issue.code;
			return never;
		}
	}
}

export function connectionStatusLabel(status: ConnectionStatus | string): string {
	switch (status) {
		case 'laid':
			return 'Laid';
		case 'tested':
			return 'Tested';
		default:
			return 'Planned';
	}
}

export function dmxAlignLabel(mode: DmxAlign): string {
	switch (mode) {
		case 'x1_10':
			return 'Steps of 10 (1, 11, 21 …)';
		case 'x0_10':
			return 'Steps of 10 (1, 10, 20 …)';
		case 'x1_100':
			return 'Steps of 100 (1, 101, 201 …)';
		default:
			return 'Packed (1, 7, 13 …)';
	}
}

export function flowGroupLabel(group: FlowGroup): string {
	switch (group) {
		case 'sound':
			return 'Sound';
		case 'light':
			return 'Light';
		case 'video':
			return 'Video';
		case 'network':
			return 'Network';
		case 'power':
			return 'Power';
		default:
			return 'All';
	}
}

export function portDirLabel(dir: 'in' | 'out' | 'io'): string {
	return dir === 'in' ? 'Input' : dir === 'out' ? 'Output' : 'In/Out';
}
