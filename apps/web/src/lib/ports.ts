// What a device's built-in connectors are called. A plain `.ts` on purpose, like
// `#lib/cable`: "DMX In" and "Power Out" are what the panel itself is printed
// with, in German warehouses as much as English ones, so wuchale must not
// extract them into the catalogue.

/**
 * The two departments with a naming rule for panels. Ids rather than names:
 * both rows are seeded by the `seed_categories` migration with these ids, and
 * the names are editable on /admin/categories.
 */
export const LIGHT_CATEGORY_ID = 'catg_light';
export const POWER_CATEGORY_ID = 'catg_power';

type ConnectorLike = {
	name: string;
	family?: string | null;
	gender?: string | null;
	categoryId?: string | null;
};

/**
 * Whether a connector on a device is where power or signal comes in.
 *
 * The rule is the department's `cableInputGender`, read from the device's side
 * this time: a cable's feeding end plugs into the source, so its far end — the
 * opposite gender — lands on the device, whose input therefore has the gender
 * the department names. Male for Strom (a C14 inlet, a TRUE1 in), male for
 * Licht (a fixture's DMX in), female for Audio (a mixer's mic in).
 *
 * powerCON is the exception it always is: its direction is the colour keying,
 * not the contacts — blue is the inlet, grey the outlet.
 */
export function portDirection(
	connector: ConnectorLike,
	inputGender: string | null | undefined
): 'in' | 'out' | null {
	const words = connector.name.toLowerCase().split(/\s+/);
	if (words.some((w) => w === 'blau' || w === 'blue')) return 'in';
	if (words.some((w) => w === 'grau' || w === 'grey' || w === 'gray')) return 'out';
	if (!connector.gender || !inputGender) return null;
	return connector.gender === inputGender ? 'in' : 'out';
}

/**
 * Whether a port must be connected for the production's connection check —
 * see `ProductPort.requirement`. `required` stands alone; lines sharing a
 * letter are alternatives, one set of cables on any of them is enough.
 */
export const PORT_REQUIREMENTS = ['required', 'A', 'B'] as const;
export type PortRequirement = (typeof PORT_REQUIREMENTS)[number];

export function portRequirement(value: string | null | undefined): PortRequirement | null {
	return (PORT_REQUIREMENTS as readonly string[]).includes(value ?? '')
		? (value as PortRequirement)
		: null;
}

/** What the chip on a port line moves to on the next click: — → ● → A → B → —. */
export function nextPortRequirement(value: PortRequirement | null): PortRequirement | null {
	if (value === null) return PORT_REQUIREMENTS[0];
	const i = PORT_REQUIREMENTS.indexOf(value);
	return PORT_REQUIREMENTS[i + 1] ?? null;
}

/** What a port carries and which way, where a rule knows it. */
export type PortFlow = { kind: 'Power' | 'DMX'; direction: 'in' | 'out' | null };

/**
 * The kind and direction of one connector on one device — the rule behind both
 * the label suggestions and the connection check's sense of which ports feed.
 *
 * - Anything in the Power department is power, whatever the device is — a
 *   moving head's powerCON is as much power as a distro's Schuko.
 * - An XLR on a Light product carries DMX, not audio, whichever department the
 *   connector itself is filed under (XLR3 is Audio in the catalogue).
 *
 * Null for everything else: an XLR on a mixer is "Mic 1–16" or "Main L", and
 * no rule guesses that better than the person typing it.
 */
export function portFlow(
	connector: ConnectorLike,
	productCategoryId: string | null | undefined,
	categories: readonly { id: string; cableInputGender?: string | null }[]
): PortFlow | null {
	const inputGenderOf = (id: string) =>
		categories.find((c) => c.id === id)?.cableInputGender ?? null;

	if (connector.categoryId === POWER_CATEGORY_ID) {
		return {
			kind: 'Power',
			direction: portDirection(connector, inputGenderOf(POWER_CATEGORY_ID))
		};
	}
	if (
		productCategoryId === LIGHT_CATEGORY_ID &&
		/^xlr/i.test(connector.family?.trim() || connector.name)
	) {
		return { kind: 'DMX', direction: portDirection(connector, inputGenderOf(LIGHT_CATEGORY_ID)) };
	}
	return null;
}

/**
 * The labels worth offering for one connector on one device, and the one to
 * fill in unasked where the direction is knowable.
 */
export function portLabelSuggestions(
	connector: ConnectorLike,
	productCategoryId: string | null | undefined,
	categories: readonly { id: string; cableInputGender?: string | null }[]
): { labels: string[]; preferred: string | null } {
	const flow = portFlow(connector, productCategoryId, categories);
	if (!flow) {
		// An audio XLR on a device: the panel's socket is an input (a mixer's mic
		// input), its plug an output. Only XLR — a jack is a socket either way.
		const family = (
			connector.family?.trim() ||
			connector.name.trim().split(/\s+/)[0] ||
			''
		).toLowerCase();
		const gender = connector.gender?.toLowerCase();
		if (
			/^xlr/.test(family) &&
			suggestPortSignal(connector, productCategoryId, categories) === 'audio'
		) {
			const labels = ['Input', 'Output'];
			return {
				labels,
				preferred: gender === 'female' ? labels[0] : gender === 'male' ? labels[1] : null
			};
		}
		return { labels: [], preferred: null };
	}
	const labels = [`${flow.kind} In`, `${flow.kind} Out`];
	return {
		labels,
		preferred: flow.direction === 'in' ? labels[0] : flow.direction === 'out' ? labels[1] : null
	};
}

// ── What a line carries, and what its lines are called ───────────────────────

/**
 * What a port carries — `ProductPort.signal`. Lowercase on purpose: these are
 * keys, translated for display in `#lib/port-signals.svelte.ts`. AES50 is a
 * signal of its own although it runs on etherCON: it is a point-to-point link
 * between a desk and a stagebox and must never be patched into a switch.
 */
export const PORT_SIGNALS = [
	'audio',
	'aes50',
	'speaker',
	'dmx',
	'ethernet',
	'sdi',
	'hdmi',
	'power',
	'usb',
	'other'
] as const;
export type PortSignal = (typeof PORT_SIGNALS)[number];

export function portSignal(value: string | null | undefined): PortSignal | null {
	return (PORT_SIGNALS as readonly string[]).includes(value ?? '') ? (value as PortSignal) : null;
}

/**
 * The signal to fill in when a connector is picked — only a suggestion, the
 * form keeps whatever somebody chose. Power and DMX follow `portFlow`; the
 * rest goes by the connector's family. An etherCON is suggested as Ethernet,
 * which is what it is on most devices; a stagebox's AES50 ports are changed
 * by hand.
 */
export function suggestPortSignal(
	connector: ConnectorLike,
	productCategoryId: string | null | undefined,
	categories: readonly { id: string; cableInputGender?: string | null }[]
): PortSignal | null {
	const flow = portFlow(connector, productCategoryId, categories);
	if (flow) return flow.kind === 'Power' ? 'power' : 'dmx';
	const family = (connector.family?.trim() || connector.name.trim().split(/\s+/)[0] || '')
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '');
	if (/^(rj45|ethercon|cat\d)/.test(family)) return 'ethernet';
	if (/^bnc/.test(family)) return 'sdi';
	if (/^hdmi/.test(family)) return 'hdmi';
	if (/^(speakon|nl\d)/.test(family)) return 'speaker';
	if (/^usb/.test(family)) return 'usb';
	if (/^(xlr|klinke|jack|trs|ts|miniklinke|cinch|rca)/.test(family)) return 'audio';
	return null;
}

/** A, B … Z, AA, AB … — like spreadsheet columns, so a 30-port panel still reads. */
function letters(n: number): string {
	let s = '';
	for (let i = n; i > 0; i = Math.floor((i - 1) / 26))
		s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
	return s;
}

/**
 * The names of one panel line's ports, one per `count`: what a patch list and
 * the cabling plan call them.
 *
 * `namePattern` decides: `#` counts from 1 ("In #" → In 1 … In 16), `#9` from
 * 9 ("Out #9" → Out 9 … Out 16), `@` runs A, B, C ("AES50 @"). Without a
 * pattern, the label — else the connector's name — stands for a single port and
 * is numbered for several ("DMX Out" ×4 → DMX Out 1 … DMX Out 4). A pattern
 * without a placeholder is treated like a label.
 */
export function portNames(port: {
	count: number;
	label?: string | null;
	namePattern?: string | null;
	connectorName: string;
}): string[] {
	const count = Math.max(1, Math.round(port.count));
	const pattern = port.namePattern?.trim() || '';
	const placeholder = /#(\d*)|@/.exec(pattern);
	if (placeholder) {
		const before = pattern.slice(0, placeholder.index);
		const after = pattern.slice(placeholder.index + placeholder[0].length);
		const start = placeholder[0] === '@' ? 1 : Number(placeholder[1] || 1);
		return Array.from({ length: count }, (_, i) => {
			const n = start + i;
			return before + (placeholder[0] === '@' ? letters(n) : String(n)) + after;
		});
	}
	const base = pattern || port.label?.trim() || port.connectorName.trim();
	if (count === 1) return [base];
	return Array.from({ length: count }, (_, i) => `${base} ${i + 1}`);
}

/** Whether a line's text is a naming pattern (`#`, `#9` or `@`) rather than a plain label. */
export function hasNamePlaceholder(text: string | null | undefined): boolean {
	return /#\d*|@/.test(text ?? '');
}

/**
 * The one field the form shows for a line → what is stored. A pattern ("In #")
 * is kept as `namePattern`, and the label becomes the range it names ("In
 * 1–16", "AES50 A–B"), which is how the device page and the connection check
 * show it. Plain text is the label, as it always was.
 */
export function portLineFields(
	text: string,
	count: number,
	connectorName: string
): { label: string | null; namePattern: string | null } {
	const t = text.trim();
	if (!t) return { label: null, namePattern: null };
	const placeholder = /#(\d*)|@/.exec(t);
	if (!placeholder) return { label: t, namePattern: null };
	const names = portNames({ count, namePattern: t, connectorName });
	if (names.length === 1) return { label: names[0], namePattern: t };
	const before = t.slice(0, placeholder.index);
	const after = t.slice(placeholder.index + placeholder[0].length);
	const token = (name: string) => name.slice(before.length, name.length - after.length);
	return {
		label: `${before}${token(names[0])}–${token(names[names.length - 1])}${after}`,
		namePattern: t
	};
}

/** What the form's one field shows for a stored line: its pattern, else its label. */
export function portLineText(port: { label?: string | null; namePattern?: string | null }) {
	return port.namePattern?.trim() || port.label?.trim() || '';
}
