import type { PortSignal } from '#lib/ports.js';

// The interface half of `PORT_SIGNALS` in #lib/ports.ts: what each signal is
// called in the reader's language. A `.svelte.ts` so wuchale extracts them.

export function portSignalLabel(signal: PortSignal): string {
	switch (signal) {
		case 'audio':
			return 'Audio (analog)';
		case 'aes50':
			return 'AES50';
		case 'speaker':
			return 'Speaker';
		case 'dmx':
			return 'DMX';
		case 'ethernet':
			return 'Ethernet';
		case 'sdi':
			return 'SDI';
		case 'hdmi':
			return 'HDMI';
		case 'power':
			return 'Power';
		case 'usb':
			return 'USB';
		case 'other':
			return 'Other';
		default: {
			const never: never = signal;
			return never;
		}
	}
}
