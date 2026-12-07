// The cabling plan's rules, pure: which ports a device has, what is wrong with
// the plan, the DMX patch that follows from the cables, and where the signal
// flow drawing puts everything. A plain `.ts` like `#lib/ports` — port names
// and connector names are what the panels say, not interface copy. Findings
// carry a code and values; their wording is in `#lib/cabling-issues.svelte.ts`.
//
// The service (`services/cabling.ts`) builds a `Plan` from the database and
// hands it here; the page does the same with what `getCabling` sent, so the
// checks run in the browser and answer while someone is still typing.

import { connectorBase } from './cable.js';
import { naturalCompare } from './sort.js';
import { portFlow, portNames, portSignal, suggestPortSignal, type PortSignal } from './ports.js';

// ── Ports ──────────────────────────────────────────────────────────────────

export type PortDir = 'in' | 'out' | 'io';

/** One single port of a device in the plan — "In 7", "DMX Out". */
export type PlanPort = {
	name: string;
	signal: PortSignal;
	dir: PortDir;
	/** The connector's name, "XLR3 F". */
	connector: string;
	/** What it mates with, lowercased — "xlr3", "rj45". */
	family: string;
};

type ConnectorLike = {
	name: string;
	family?: string | null;
	gender?: string | null;
	categoryId?: string | null;
};

export type ProductPortLike = {
	count: number;
	label: string | null;
	namePattern?: string | null;
	signal?: string | null;
	connector: ConnectorLike;
};

const IN_WORDS = /(^|[\s\-_/])(in|input|inputs|eingang|eingänge|inlet|rx|return)(\b|$|[\s\d])/i;
const OUT_WORDS =
	/(^|[\s\-_/])(out|output|outputs|thru|through|link|ausgang|ausgänge|outlet|tx|send|main|aux)(\b|$|[\s\d])/i;

/** Families that are the same plug under two names. */
const FAMILY_ALIAS: Record<string, string> = {
	ethercon: 'rj45',
	nl4: 'speakon',
	nl2: 'speakon',
	nl8: 'speakon'
};

export function connectorFamilyKey(connector: ConnectorLike | null | undefined): string {
	if (!connector) return '';
	const raw = (connector.family?.trim() || connectorBase(connector.name) || '').toLowerCase();
	const word = raw.split(/\s+/)[0] ?? '';
	return FAMILY_ALIAS[word] ?? raw;
}

/**
 * Which way a port line points. The connector's rule where there is one (a
 * fixture's DMX In is male, a distro's Schuko out female), else the words of
 * its label — "In 1–16", "Main Out", "DMX Thru". A network or AES50 port is
 * both ways; whatever says nothing is too.
 */
export function portLineDirection(
	port: ProductPortLike,
	signal: PortSignal,
	productCategoryId: string | null | undefined,
	categories: readonly { id: string; cableInputGender?: string | null }[]
): PortDir {
	if (signal === 'ethernet' || signal === 'aes50' || signal === 'usb') return 'io';
	const text = `${port.label ?? ''} ${port.namePattern ?? ''}`.trim();
	if (text) {
		const isIn = IN_WORDS.test(text);
		const isOut = OUT_WORDS.test(text);
		if (isIn && !isOut) return 'in';
		if (isOut && !isIn) return 'out';
	}
	const flow = portFlow(port.connector, productCategoryId, categories);
	if (flow?.direction) return flow.direction;
	return 'io';
}

/** The single ports of a product's panel, in panel order. */
export function devicePorts(
	ports: readonly ProductPortLike[],
	productCategoryId: string | null | undefined,
	categories: readonly { id: string; cableInputGender?: string | null }[]
): PlanPort[] {
	const out: PlanPort[] = [];
	const seen = new Set<string>();
	for (const p of ports) {
		const signal =
			portSignal(p.signal) ??
			suggestPortSignal(p.connector, productCategoryId, categories) ??
			'other';
		const dir = portLineDirection(p, signal, productCategoryId, categories);
		const family = connectorFamilyKey(p.connector);
		for (const raw of portNames({
			count: p.count,
			label: p.label,
			namePattern: p.namePattern,
			connectorName: p.connector.name
		})) {
			// Two lines named alike ("DMX" on XLR3 and on XLR5) stay apart.
			let name = raw;
			for (let n = 2; seen.has(name); n++) name = `${raw} (${n})`;
			seen.add(name);
			out.push({ name, signal, dir, connector: p.connector.name, family });
		}
	}
	return out;
}

// ── The plan ───────────────────────────────────────────────────────────────

export type PlanDevice = {
	id: string;
	name: string;
	areaId: string | null;
	ports: PlanPort[];
	/** DMX channels it takes — 0 for anything that is not a fixture. */
	footprint: number;
	dmxUniverse: number | null;
	dmxAddress: number | null;
	dmxLinkId: string | null;
	ip: string | null;
	notes: string | null;
	portLabels: Record<string, string>;
	portUniverses: Record<string, number>;
};

export const CONNECTION_STATUSES = ['planned', 'laid', 'tested'] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export type PlanConnection = {
	id: string;
	aDeviceId: string;
	aPort: string;
	bDeviceId: string;
	bPort: string;
	label: string | null;
	cableType: string | null;
	lengthCm: number | null;
	status: string;
	notes: string | null;
};

export const DMX_ALIGN_MODES = ['dense', 'x1_10', 'x0_10', 'x1_100'] as const;
export type DmxAlign = (typeof DMX_ALIGN_MODES)[number];

export function dmxAlign(value: string | null | undefined): DmxAlign {
	return (DMX_ALIGN_MODES as readonly string[]).includes(value ?? '')
		? (value as DmxAlign)
		: 'dense';
}

export type PlanUniverse = { number: number; name: string | null; align: string };

export type Plan = {
	devices: PlanDevice[];
	connections: PlanConnection[];
	universes: PlanUniverse[];
};

// ── Findings ───────────────────────────────────────────────────────────────

export type IssueLevel = 'error' | 'warn' | 'info';
export type IssueRef = { kind: 'device' | 'connection' | 'universe'; ids: string[] };

export type IssueCode =
	| 'device_missing'
	| 'port_missing'
	| 'signal_mismatch'
	| 'out_to_out'
	| 'in_to_in'
	| 'adapter_needed'
	| 'cable_type_missing'
	| 'length_missing'
	| 'port_double'
	| 'dmx_two_lines'
	| 'dmx_manual_mismatch'
	| 'dmx_no_universe'
	| 'dmx_beyond_512'
	| 'dmx_full'
	| 'dmx_full_fragmented'
	| 'dmx_overlap'
	| 'dmx_nearly_full'
	| 'dmx_link_universe'
	| 'dmx_link_footprint'
	| 'ip_invalid'
	| 'ip_duplicate'
	| 'no_area'
	| 'open_point';

export type Issue = {
	level: IssueLevel;
	code: IssueCode;
	/** Values for the message, by position. */
	params: (string | number)[];
	signal?: PortSignal;
	ref: IssueRef;
};

// ── DMX ────────────────────────────────────────────────────────────────────

/** The next start address the universe's layout allows at or after `a`. */
export function alignNext(mode: DmxAlign, a: number): number {
	if (mode === 'x1_10') return a <= 1 ? 1 : Math.ceil((a - 1) / 10) * 10 + 1;
	if (mode === 'x0_10') return a <= 1 ? 1 : Math.ceil(a / 10) * 10;
	if (mode === 'x1_100') return a <= 1 ? 1 : Math.ceil((a - 1) / 100) * 100 + 1;
	return Math.max(1, a);
}

export type DmxFixture = {
	deviceId: string;
	universe: number | null;
	/** How it got its universe. */
	via: 'cable' | 'manual' | null;
	/** Position along its line, for sorting. */
	chainIndex: number;
	/** The output its line starts at — "Node 1 · DMX A". */
	source: string;
	footprint: number;
	address: number | null;
	pinned: boolean;
	problem: 'beyond_512' | 'full' | 'overlap' | null;
	/** The device whose address it shares. */
	linkId: string | null;
};

export type DmxUniverseReport = {
	number: number;
	name: string | null;
	align: DmxAlign;
	fixtures: DmxFixture[];
	/** Channels taken, linked devices counted once. */
	used: number;
	/** The last channel in use. */
	maxEnd: number;
	/** Outputs that send this universe. */
	sources: { deviceId: string; port: string }[];
};

export type DmxReport = {
	universes: DmxUniverseReport[];
	fixtures: Map<string, DmxFixture>;
};

const key = (deviceId: string, port: string) => `${deviceId}\u0000${port}`;

function portOf(d: PlanDevice | undefined, name: string): PlanPort | undefined {
	return d?.ports.find((p) => p.name === name);
}

/** The connection's two ends as source and target, by the ports' directions. */
export function orient(
	c: PlanConnection,
	byId: Map<string, PlanDevice>
): {
	from: { deviceId: string; port: string };
	to: { deviceId: string; port: string };
	directed: boolean;
} {
	const a = { deviceId: c.aDeviceId, port: c.aPort };
	const b = { deviceId: c.bDeviceId, port: c.bPort };
	const pa = portOf(byId.get(a.deviceId), a.port);
	const pb = portOf(byId.get(b.deviceId), b.port);
	if (pa?.dir === 'in' || pb?.dir === 'out') return { from: b, to: a, directed: true };
	if (pa?.dir === 'out' || pb?.dir === 'in') return { from: a, to: b, directed: true };
	return { from: a, to: b, directed: false };
}

/** The signal a cable carries: its ends' signal, `other` where neither says. */
export function connectionSignal(c: PlanConnection, byId: Map<string, PlanDevice>): PortSignal {
	const pa = portOf(byId.get(c.aDeviceId), c.aPort);
	const pb = portOf(byId.get(c.bDeviceId), c.bPort);
	if (pa && pa.signal !== 'other') return pa.signal;
	if (pb && pb.signal !== 'other') return pb.signal;
	return 'other';
}

function traceDmx(plan: Plan, byId: Map<string, PlanDevice>, add: (i: Issue) => void): DmxReport {
	// Directed DMX edges: output → input.
	const next = new Map<string, { deviceId: string; port: string }>();
	for (const c of plan.connections) {
		const pa = portOf(byId.get(c.aDeviceId), c.aPort);
		const pb = portOf(byId.get(c.bDeviceId), c.bPort);
		if (pa?.signal !== 'dmx' || pb?.signal !== 'dmx') continue;
		const { from, to } = orient(c, byId);
		next.set(key(from.deviceId, from.port), to);
	}

	const sources: { deviceId: string; port: string; universe: number; label: string }[] = [];
	for (const d of plan.devices) {
		for (const p of d.ports) {
			const u = d.portUniverses[p.name];
			if (p.signal === 'dmx' && p.dir !== 'in' && u) {
				sources.push({ deviceId: d.id, port: p.name, universe: u, label: `${d.name} · ${p.name}` });
			}
		}
	}
	sources.sort(
		(a, b) =>
			a.universe - b.universe ||
			naturalCompare(byId.get(a.deviceId)!.name, byId.get(b.deviceId)!.name) ||
			naturalCompare(a.port, b.port)
	);

	const reached = new Map<string, { universe: number; chainIndex: number; source: string }>();
	let index = 0;
	const walk = (deviceId: string, universe: number, source: string, depth: number) => {
		if (depth > 1000) return;
		const d = byId.get(deviceId);
		if (!d) return;
		const prev = reached.get(deviceId);
		if (prev) {
			if (prev.universe !== universe) {
				add({
					level: 'error',
					code: 'dmx_two_lines',
					params: [d.name, prev.universe, universe],
					signal: 'dmx',
					ref: { kind: 'device', ids: [deviceId] }
				});
			}
			return;
		}
		reached.set(deviceId, { universe, chainIndex: index++, source });
		for (const p of d.ports) {
			if (p.signal !== 'dmx' || p.dir === 'in' || d.portUniverses[p.name]) continue;
			const n = next.get(key(d.id, p.name));
			if (n) walk(n.deviceId, universe, source, depth + 1);
		}
	};
	for (const s of sources) {
		const n = next.get(key(s.deviceId, s.port));
		if (n) walk(n.deviceId, s.universe, s.label, 0);
	}

	const fixtures = new Map<string, DmxFixture>();
	const byUniverse = new Map<number, DmxFixture[]>();
	const withChannels = plan.devices.filter((d) => d.footprint > 0);
	withChannels.forEach((d, i) => {
		const t = reached.get(d.id);
		const universe = t?.universe ?? d.dmxUniverse ?? null;
		if (t && d.dmxUniverse && d.dmxUniverse !== t.universe) {
			add({
				level: 'warn',
				code: 'dmx_manual_mismatch',
				params: [d.name, d.dmxUniverse, t.universe],
				signal: 'dmx',
				ref: { kind: 'device', ids: [d.id] }
			});
		}
		const link =
			d.dmxLinkId && d.dmxLinkId !== d.id && (byId.get(d.dmxLinkId)?.footprint ?? 0) > 0
				? d.dmxLinkId
				: null;
		const f: DmxFixture = {
			deviceId: d.id,
			universe,
			via: t ? 'cable' : d.dmxUniverse ? 'manual' : null,
			chainIndex: t ? t.chainIndex : 1e6 + i,
			source: t?.source ?? '',
			footprint: d.footprint,
			address: null,
			pinned: false,
			problem: null,
			linkId: link
		};
		fixtures.set(d.id, f);
		if (!universe) {
			add({
				level: 'warn',
				code: 'dmx_no_universe',
				params: [d.name],
				signal: 'dmx',
				ref: { kind: 'device', ids: [d.id] }
			});
			return;
		}
		if (!byUniverse.has(universe)) byUniverse.set(universe, []);
		byUniverse.get(universe)!.push(f);
	});
	for (const s of sources) if (!byUniverse.has(s.universe)) byUniverse.set(s.universe, []);
	for (const u of plan.universes) if (!byUniverse.has(u.number)) byUniverse.set(u.number, []);

	const universes: DmxUniverseReport[] = [];
	for (const u of [...byUniverse.keys()].sort((a, b) => a - b)) {
		const list = byUniverse.get(u)!.sort((a, b) => a.chainIndex - b.chainIndex);
		const settings = plan.universes.find((x) => x.number === u);
		const align = dmxAlign(settings?.align);
		const placed: DmxFixture[] = [];
		const nameOf = (f: DmxFixture) => byId.get(f.deviceId)!.name;

		// Pinned addresses first, they decide where the rest may go.
		for (const f of list) {
			if (f.linkId) continue;
			const pin = byId.get(f.deviceId)!.dmxAddress;
			if (!pin) continue;
			f.address = pin;
			f.pinned = true;
			placed.push(f);
			if (pin < 1 || pin + f.footprint - 1 > 512) {
				f.problem = 'beyond_512';
				add({
					level: 'error',
					code: 'dmx_beyond_512',
					params: [nameOf(f), pin, f.footprint, u, pin + f.footprint - 1],
					signal: 'dmx',
					ref: { kind: 'device', ids: [f.deviceId] }
				});
			}
		}
		// The rest in the order the cable reaches them.
		let cursor = 1;
		for (const f of list) {
			if (f.linkId) continue;
			if (f.pinned) {
				cursor = Math.max(cursor, f.address! + f.footprint);
				continue;
			}
			let a = alignNext(align, cursor);
			let ok = false;
			for (let guard = 0; guard < 1000 && a + f.footprint - 1 <= 512; guard++) {
				const clash = placed.find(
					(o) => a <= o.address! + o.footprint - 1 && o.address! <= a + f.footprint - 1
				);
				if (!clash) {
					ok = true;
					break;
				}
				a = alignNext(align, clash.address! + clash.footprint);
			}
			if (ok) {
				f.address = a;
				placed.push(f);
				cursor = a + f.footprint;
			} else {
				f.problem = 'full';
				const free = Math.max(0, 512 - placed.reduce((s, o) => s + o.footprint, 0));
				add({
					level: 'error',
					code: free >= f.footprint ? 'dmx_full_fragmented' : 'dmx_full',
					params: [u, nameOf(f), f.footprint, free],
					signal: 'dmx',
					ref: { kind: 'universe', ids: [String(u)] }
				});
			}
		}
		const sorted = placed.slice().sort((a, b) => a.address! - b.address!);
		for (let i = 0; i < sorted.length; i++) {
			for (let j = i + 1; j < sorted.length; j++) {
				const a = sorted[i];
				const b = sorted[j];
				if (b.address! > a.address! + a.footprint - 1) break;
				a.problem ??= 'overlap';
				b.problem ??= 'overlap';
				add({
					level: 'error',
					code: 'dmx_overlap',
					params: [
						u,
						nameOf(a),
						`${a.address}–${a.address! + a.footprint - 1}`,
						nameOf(b),
						`${b.address}–${b.address! + b.footprint - 1}`
					],
					signal: 'dmx',
					ref: { kind: 'universe', ids: [String(u)] }
				});
			}
		}
		const used = placed.reduce((s, o) => s + o.footprint, 0);
		const maxEnd = placed.reduce((m, o) => Math.max(m, o.address! + o.footprint - 1), 0);
		if (used / 512 >= 0.9 && !list.some((f) => f.problem === 'full')) {
			add({
				level: 'warn',
				code: 'dmx_nearly_full',
				params: [u, Math.round((used / 512) * 100)],
				signal: 'dmx',
				ref: { kind: 'universe', ids: [String(u)] }
			});
		}
		universes.push({
			number: u,
			name: settings?.name ?? null,
			align,
			fixtures: list,
			used,
			maxEnd,
			sources: sources
				.filter((s) => s.universe === u)
				.map((s) => ({ deviceId: s.deviceId, port: s.port }))
		});
	}

	// Devices sharing another's address follow it.
	for (const f of fixtures.values()) {
		if (!f.linkId) continue;
		const t = fixtures.get(f.linkId);
		const name = byId.get(f.deviceId)!.name;
		f.address = t?.address ?? null;
		if (t?.universe && f.universe && t.universe !== f.universe) {
			add({
				level: 'warn',
				code: 'dmx_link_universe',
				params: [name, byId.get(t.deviceId)!.name, f.universe, t.universe],
				signal: 'dmx',
				ref: { kind: 'device', ids: [f.deviceId] }
			});
		}
		if (t && t.footprint !== f.footprint) {
			add({
				level: 'warn',
				code: 'dmx_link_footprint',
				params: [name, byId.get(t.deviceId)!.name, f.footprint, t.footprint],
				signal: 'dmx',
				ref: { kind: 'device', ids: [f.deviceId] }
			});
		}
	}
	return { universes, fixtures };
}

// ── The whole check ────────────────────────────────────────────────────────

export type Analysis = {
	issues: Issue[];
	dmx: DmxReport;
	/** Connections on each port, by `portKey`. */
	portUse: Map<string, PlanConnection[]>;
};

export const portKey = key;

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const OPEN = /\?\?/;

export function analyzePlan(plan: Plan): Analysis {
	const issues: Issue[] = [];
	const add = (i: Issue) => issues.push(i);
	const byId = new Map(plan.devices.map((d) => [d.id, d]));

	const portUse = new Map<string, PlanConnection[]>();
	for (const c of plan.connections) {
		for (const [d, p] of [
			[c.aDeviceId, c.aPort],
			[c.bDeviceId, c.bPort]
		]) {
			const k = key(d, p);
			if (!portUse.has(k)) portUse.set(k, []);
			portUse.get(k)!.push(c);
		}
	}

	const adapters = new Map<string, PlanConnection[]>();
	const noLength: PlanConnection[] = [];
	for (const c of plan.connections) {
		const ref: IssueRef = { kind: 'connection', ids: [c.id] };
		const A = byId.get(c.aDeviceId);
		const B = byId.get(c.bDeviceId);
		if (!A || !B) {
			add({ level: 'error', code: 'device_missing', params: [c.label ?? ''], ref });
			continue;
		}
		const pa = portOf(A, c.aPort);
		const pb = portOf(B, c.bPort);
		if (!pa || !pb) {
			add({
				level: 'error',
				code: 'port_missing',
				params: [!pa ? A.name : B.name, !pa ? c.aPort : c.bPort],
				ref
			});
			continue;
		}
		const signal = connectionSignal(c, byId);
		const ends = [`${A.name} · ${pa.name}`, `${B.name} · ${pb.name}`];
		if (pa.signal !== pb.signal && pa.signal !== 'other' && pb.signal !== 'other') {
			add({
				level: 'error',
				code: 'signal_mismatch',
				params: [c.label ?? '', pa.signal, ends[0], pb.signal, ends[1]],
				signal,
				ref
			});
		}
		if (pa.dir === 'out' && pb.dir === 'out') {
			add({ level: 'error', code: 'out_to_out', params: [c.label ?? '', ...ends], signal, ref });
		}
		if (pa.dir === 'in' && pb.dir === 'in') {
			add({ level: 'error', code: 'in_to_in', params: [c.label ?? '', ...ends], signal, ref });
		}
		if (pa.family && pb.family && pa.family !== pb.family) {
			const k = `${pa.connector} → ${pb.connector}`;
			if (!adapters.has(k)) adapters.set(k, []);
			adapters.get(k)!.push(c);
		}
		if (!c.cableType?.trim()) {
			add({
				level: 'warn',
				code: 'cable_type_missing',
				params: [c.label ?? '', ...ends],
				signal,
				ref
			});
		} else if (!c.lengthCm) {
			noLength.push(c);
		}
	}
	for (const [k, list] of adapters) {
		add({
			level: 'warn',
			code: 'adapter_needed',
			params: [
				k,
				list.length,
				list
					.slice(0, 4)
					.map((c) => `${byId.get(c.aDeviceId)!.name} → ${byId.get(c.bDeviceId)!.name}`)
					.join(', ') + (list.length > 4 ? ' …' : '')
			],
			ref: { kind: 'connection', ids: list.map((c) => c.id) }
		});
	}
	if (noLength.length) {
		add({
			level: 'info',
			code: 'length_missing',
			params: [noLength.length, plan.connections.length],
			ref: { kind: 'connection', ids: noLength.map((c) => c.id) }
		});
	}
	for (const [k, list] of portUse) {
		if (list.length < 2) continue;
		const [deviceId, port] = k.split('\u0000');
		const d = byId.get(deviceId);
		if (!d || !portOf(d, port)) continue;
		add({
			level: 'error',
			code: 'port_double',
			params: [d.name, port, list.length],
			ref: { kind: 'device', ids: [deviceId] }
		});
	}

	const dmx = traceDmx(plan, byId, add);

	const ips = new Map<string, PlanDevice[]>();
	for (const d of plan.devices) {
		const ip = d.ip?.trim();
		if (!ip) continue;
		if (!IPV4.test(ip) || ip.split('.').some((n) => +n > 255)) {
			add({
				level: 'warn',
				code: 'ip_invalid',
				params: [d.name, ip],
				signal: 'ethernet',
				ref: { kind: 'device', ids: [d.id] }
			});
		}
		if (!ips.has(ip)) ips.set(ip, []);
		ips.get(ip)!.push(d);
	}
	for (const [ip, list] of ips) {
		if (list.length < 2) continue;
		add({
			level: 'error',
			code: 'ip_duplicate',
			params: [ip, list.map((d) => d.name).join(', ')],
			signal: 'ethernet',
			ref: { kind: 'device', ids: list.map((d) => d.id) }
		});
	}

	const noArea = plan.devices.filter((d) => !d.areaId);
	if (noArea.length) {
		add({
			level: 'info',
			code: 'no_area',
			params: [
				noArea
					.slice(0, 6)
					.map((d) => d.name)
					.join(', '),
				Math.max(0, noArea.length - 6)
			],
			ref: { kind: 'device', ids: noArea.map((d) => d.id) }
		});
	}
	for (const d of plan.devices) {
		for (const [port, label] of Object.entries(d.portLabels)) {
			if (OPEN.test(label)) {
				add({
					level: 'info',
					code: 'open_point',
					params: [`${d.name} · ${port}`, label],
					ref: { kind: 'device', ids: [d.id] }
				});
			}
		}
		if (d.notes && OPEN.test(d.notes)) {
			add({
				level: 'info',
				code: 'open_point',
				params: [d.name, d.notes],
				ref: { kind: 'device', ids: [d.id] }
			});
		}
	}
	for (const c of plan.connections) {
		if (c.notes && OPEN.test(c.notes)) {
			add({
				level: 'info',
				code: 'open_point',
				params: [c.label ?? '', c.notes],
				ref: { kind: 'connection', ids: [c.id] }
			});
		}
	}

	const order = { error: 0, warn: 1, info: 2 } as const;
	issues.sort((a, b) => order[a.level] - order[b.level]);
	return { issues, dmx, portUse };
}

// ── Helpers for the page ───────────────────────────────────────────────────

/**
 * The ports a free port could be cabled to: same signal (or one that says
 * nothing), not pointing the same way, not taken. Best first — a port whose
 * connector mates, then by device and port name.
 */
export function connectCandidates(
	plan: Plan,
	portUse: Map<string, PlanConnection[]>,
	deviceId: string,
	portName: string
): { deviceId: string; port: PlanPort; adapter: boolean }[] {
	const me = plan.devices.find((d) => d.id === deviceId);
	const mine = portOf(me, portName);
	if (!me || !mine) return [];
	const out: { deviceId: string; port: PlanPort; adapter: boolean; device: string }[] = [];
	for (const d of plan.devices) {
		if (d.id === deviceId) continue;
		for (const p of d.ports) {
			if (portUse.has(key(d.id, p.name))) continue;
			if (mine.signal !== 'other' && p.signal !== 'other' && p.signal !== mine.signal) continue;
			if (mine.dir !== 'io' && p.dir === mine.dir) continue;
			out.push({
				deviceId: d.id,
				port: p,
				adapter: !!mine.family && !!p.family && mine.family !== p.family,
				device: d.name
			});
		}
	}
	out.sort(
		(a, b) =>
			Number(a.adapter) - Number(b.adapter) ||
			naturalCompare(a.device, b.device) ||
			naturalCompare(a.port.name, b.port.name)
	);
	return out.map(({ deviceId, port, adapter }) => ({ deviceId, port, adapter }));
}

/** A cable type to suggest for two ports — "XLR3", "XLR5 → XLR3". */
export function suggestCableType(a: PlanPort | undefined, b: PlanPort | undefined): string {
	if (!a || !b) return '';
	const base = (p: PlanPort) => connectorBase(p.connector) || p.connector;
	const [x, y] = [base(a), base(b)];
	return x === y ? x : `${x} → ${y}`;
}

/** Cables to pack: one row per type and length, longest first within a type. */
export function cableSummary(
	connections: readonly PlanConnection[]
): { cableType: string; lengthCm: number | null; count: number }[] {
	const rows = new Map<string, { cableType: string; lengthCm: number | null; count: number }>();
	for (const c of connections) {
		const type = c.cableType?.trim() ?? '';
		const k = `${type}\u0000${c.lengthCm ?? ''}`;
		const row = rows.get(k) ?? { cableType: type, lengthCm: c.lengthCm, count: 0 };
		row.count++;
		rows.set(k, row);
	}
	return [...rows.values()].sort(
		(a, b) => naturalCompare(a.cableType, b.cableType) || (b.lengthCm ?? 0) - (a.lengthCm ?? 0)
	);
}

/**
 * Number the cables that have no label yet, per department: T1, T2 … for
 * sound, L1 … for light. Continues after the highest number already used.
 */
export const SIGNAL_PREFIX: Record<PortSignal, string> = {
	audio: 'T',
	aes50: 'T',
	speaker: 'T',
	dmx: 'L',
	sdi: 'V',
	hdmi: 'V',
	ethernet: 'N',
	power: 'P',
	usb: 'X',
	other: 'X'
};

export function numberCables(plan: Plan): { id: string; label: string }[] {
	const byId = new Map(plan.devices.map((d) => [d.id, d]));
	const highest = new Map<string, number>();
	for (const c of plan.connections) {
		const m = /^([A-Z])(\d+)$/.exec(c.label?.trim() ?? '');
		if (m) highest.set(m[1], Math.max(highest.get(m[1]) ?? 0, +m[2]));
	}
	const todo = plan.connections
		.filter((c) => !c.label?.trim())
		.map((c) => {
			const from = byId.get(c.aDeviceId);
			return { c, prefix: SIGNAL_PREFIX[connectionSignal(c, byId)], area: from?.areaId ?? '' };
		})
		.sort(
			(a, b) =>
				naturalCompare(a.prefix, b.prefix) ||
				naturalCompare(a.area, b.area) ||
				naturalCompare(byId.get(a.c.aDeviceId)?.name ?? '', byId.get(b.c.aDeviceId)?.name ?? '') ||
				naturalCompare(a.c.aPort, b.c.aPort)
		);
	return todo.map(({ c, prefix }) => {
		const n = (highest.get(prefix) ?? 0) + 1;
		highest.set(prefix, n);
		return { id: c.id, label: `${prefix}${n}` };
	});
}

/** The devices a DMX line passes through, in order, from one output. */
export function dmxChain(
	plan: Plan,
	deviceId: string,
	port: string
): { deviceId: string; inPort: string; outPort: string | null; connectionId: string }[] {
	const byId = new Map(plan.devices.map((d) => [d.id, d]));
	const next = new Map<string, { deviceId: string; port: string; connectionId: string }>();
	for (const c of plan.connections) {
		if (connectionSignal(c, byId) !== 'dmx') continue;
		const { from, to } = orient(c, byId);
		next.set(key(from.deviceId, from.port), { ...to, connectionId: c.id });
	}
	const chain: {
		deviceId: string;
		inPort: string;
		outPort: string | null;
		connectionId: string;
	}[] = [];
	const seen = new Set<string>([deviceId]);
	let at = next.get(key(deviceId, port));
	while (at && !seen.has(at.deviceId)) {
		seen.add(at.deviceId);
		const d = byId.get(at.deviceId);
		const thru = d?.ports.find(
			(p) =>
				p.signal === 'dmx' &&
				p.dir !== 'in' &&
				p.name !== at!.port &&
				!d.portUniverses[p.name] &&
				next.has(key(d.id, p.name))
		);
		chain.push({
			deviceId: at.deviceId,
			inPort: at.port,
			outPort: thru?.name ?? null,
			connectionId: at.connectionId
		});
		at = thru ? next.get(key(at.deviceId, thru.name)) : undefined;
	}
	return chain;
}

/**
 * For a chain being laid: the port to cable *into* on a device (its first free
 * DMX input) and the one to cable *out of* (its first free DMX output).
 */
export function freeDmxPorts(
	device: PlanDevice,
	portUse: Map<string, PlanConnection[]>
): { input: PlanPort | null; output: PlanPort | null } {
	const free = (p: PlanPort) => !portUse.has(key(device.id, p.name));
	const dmx = device.ports.filter((p) => p.signal === 'dmx');
	return {
		input:
			dmx.find((p) => p.dir === 'in' && free(p)) ??
			dmx.find((p) => p.dir === 'io' && free(p)) ??
			null,
		output:
			dmx.find((p) => p.dir === 'out' && free(p) && !device.portUniverses[p.name]) ??
			dmx.find((p) => p.dir === 'io' && free(p)) ??
			null
	};
}

// ── Signal flow drawing ────────────────────────────────────────────────────

export const FLOW_GROUPS = {
	sound: ['audio', 'aes50', 'speaker'],
	light: ['dmx', 'power'],
	video: ['sdi', 'hdmi'],
	network: ['ethernet'],
	power: ['power'],
	all: ['audio', 'aes50', 'speaker', 'dmx', 'sdi', 'hdmi', 'ethernet', 'power', 'usb', 'other']
} as const satisfies Record<string, readonly PortSignal[]>;
export type FlowGroup = keyof typeof FLOW_GROUPS;

export const SIGNAL_COLORS: Record<PortSignal, string> = {
	audio: '#2563eb',
	aes50: '#7c3aed',
	speaker: '#0891b2',
	dmx: '#dc2626',
	sdi: '#ea580c',
	hdmi: '#ca8a04',
	ethernet: '#16a34a',
	power: '#4b5563',
	usb: '#64748b',
	other: '#94a3b8'
};

export type FlowNode = {
	deviceId: string;
	x: number;
	y: number;
	w: number;
	h: number;
	left: PlanPort[];
	right: PlanPort[];
};
export type FlowEdge = {
	connectionId: string;
	d: string;
	color: string;
	label: string | null;
	lx: number;
	ly: number;
};
export type FlowLayout = {
	width: number;
	height: number;
	head: number;
	row: number;
	nodes: FlowNode[];
	edges: FlowEdge[];
};

/**
 * Where the signal flow drawing puts each device and cable: sources left,
 * targets right, a DMX line running down one column, ordered so lines cross
 * as little as a few passes manage. Text widths are estimated.
 */
export function flowLayout(
	plan: Plan,
	group: FlowGroup,
	areaName: (id: string | null) => string
): FlowLayout | null {
	const byId = new Map(plan.devices.map((d) => [d.id, d]));
	const signals = new Set<PortSignal>(FLOW_GROUPS[group]);
	const conns = plan.connections.filter(
		(c) => byId.has(c.aDeviceId) && byId.has(c.bDeviceId) && signals.has(connectionSignal(c, byId))
	);
	if (!conns.length) return null;
	const ids = [...new Set(conns.flatMap((c) => [c.aDeviceId, c.bDeviceId]))];
	const nodes = ids.map((id) => byId.get(id)!);

	type E = {
		c: PlanConnection;
		s: { deviceId: string; port: string };
		t: { deviceId: string; port: string };
		directed: boolean;
		signal: PortSignal;
		chain: boolean;
	};
	const edges: E[] = conns.map((c) => {
		const { from, to, directed } = orient(c, byId);
		const signal = connectionSignal(c, byId);
		const chain =
			signal === 'dmx' &&
			directed &&
			Object.keys(byId.get(from.deviceId)!.portUniverses).length === 0;
		return { c, s: from, t: to, directed, signal, chain };
	});
	const chainParent = new Map<string, string>();
	for (const e of edges) if (e.chain) chainParent.set(e.t.deviceId, e.s.deviceId);

	const layer = new Map<string, number>();
	const adj = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
	for (const e of edges) {
		adj.get(e.s.deviceId)!.push(e.t.deviceId);
		adj.get(e.t.deviceId)!.push(e.s.deviceId);
	}
	const indeg = new Map(nodes.map((n) => [n.id, 0]));
	const outdeg = new Map(nodes.map((n) => [n.id, 0]));
	for (const e of edges) {
		if (!e.directed) continue;
		indeg.set(e.t.deviceId, indeg.get(e.t.deviceId)! + 1);
		outdeg.set(e.s.deviceId, outdeg.get(e.s.deviceId)! + 1);
	}
	const seen = new Set<string>();
	for (const n of nodes) {
		if (seen.has(n.id)) continue;
		const comp: string[] = [];
		const stack = [n.id];
		seen.add(n.id);
		while (stack.length) {
			const x = stack.pop()!;
			comp.push(x);
			for (const y of adj.get(x)!) {
				if (!seen.has(y)) {
					seen.add(y);
					stack.push(y);
				}
			}
		}
		let roots = comp.filter((id) => indeg.get(id) === 0 && outdeg.get(id)! > 0);
		if (!roots.length)
			roots = [comp.slice().sort((a, b) => adj.get(b)!.length - adj.get(a)!.length)[0]];
		const q = [...roots];
		for (const r of roots) layer.set(r, 0);
		while (q.length) {
			const x = q.shift()!;
			for (const y of adj.get(x)!) {
				if (!layer.has(y)) {
					layer.set(y, layer.get(x)! + 1);
					q.push(y);
				}
			}
		}
	}
	// Back edges, so a loop cannot push the layout apart.
	const back = new Set<E>();
	const state = new Map<string, number>();
	const outEdges = new Map(
		nodes.map((n) => [n.id, edges.filter((e) => e.directed && !e.chain && e.s.deviceId === n.id)])
	);
	const dfs = (id: string) => {
		state.set(id, 1);
		for (const e of outEdges.get(id)!) {
			const t = e.t.deviceId;
			if (state.get(t) === 1) back.add(e);
			else if (!state.has(t)) dfs(t);
		}
		state.set(id, 2);
	};
	for (const n of nodes) if (indeg.get(n.id) === 0 && !state.has(n.id)) dfs(n.id);
	for (const n of nodes) if (!state.has(n.id)) dfs(n.id);
	for (let it = 0; it < nodes.length + 2; it++) {
		let changed = false;
		for (const e of edges) {
			const ls = layer.get(e.s.deviceId)!;
			const lt = layer.get(e.t.deviceId)!;
			if (e.chain) {
				if (lt !== ls) {
					layer.set(e.t.deviceId, ls);
					changed = true;
				}
			} else if (e.directed && !back.has(e) && lt <= ls && ls + 1 < nodes.length) {
				layer.set(e.t.deviceId, ls + 1);
				changed = true;
			}
		}
		if (!changed) break;
	}
	const chainInfo = (id: string) => {
		let depth = 0;
		let head = id;
		for (let guard = 0; chainParent.has(head) && guard < 500; guard++) {
			head = chainParent.get(head)!;
			depth++;
		}
		return { head, depth };
	};

	const side = new Map<string, 'L' | 'R'>();
	for (const e of edges) {
		const ls = layer.get(e.s.deviceId)!;
		const lt = layer.get(e.t.deviceId)!;
		side.set(key(e.s.deviceId, e.s.port), lt >= ls ? 'R' : 'L');
		side.set(key(e.t.deviceId, e.t.port), lt >= ls ? 'L' : 'R');
	}

	const HEAD = 34;
	const ROW = 15;
	const GAPX = 110;
	const GAPY = 18;
	const PAD = 20;
	const CW = 5.7;
	const short = (s: string) => (s.length > 18 ? `${s.slice(0, 17)}…` : s);
	const lbl = (n: PlanDevice, p: PlanPort) => short(n.portLabels[p.name] ?? '');

	const colKeys = [...new Set(nodes.map((n) => layer.get(n.id)!))].sort((a, b) => a - b);
	const cols = colKeys.map((l) =>
		nodes
			.filter((n) => layer.get(n.id) === l)
			.sort(
				(a, b) =>
					naturalCompare(areaName(a.areaId), areaName(b.areaId)) || naturalCompare(a.name, b.name)
			)
	);
	const nodePorts = new Map(
		nodes.map((n) => {
			const ports = n.ports.filter((p) => side.has(key(n.id, p.name)));
			return [
				n.id,
				{
					L: ports.filter((p) => side.get(key(n.id, p.name)) === 'L'),
					R: ports.filter((p) => side.get(key(n.id, p.name)) === 'R')
				}
			];
		})
	);
	const colW = cols.map((col) =>
		Math.min(
			380,
			Math.max(
				190,
				...col.map((n) => {
					const { L, R } = nodePorts.get(n.id)!;
					const tl = Math.max(0, ...L.map((p) => `${p.name} ${lbl(n, p)}`.length));
					const tr = Math.max(0, ...R.map((p) => `${p.name} ${lbl(n, p)}`.length));
					return Math.max(n.name.length * 6.8 + 24, (tl + tr) * CW + 46);
				})
			)
		)
	);
	const colX: number[] = [];
	colW.reduce((x, w, i) => ((colX[i] = x), x + w + GAPX), PAD);

	type P = { x: number; y: number; w: number; h: number; L: PlanPort[]; R: PlanPort[] };
	const pos = new Map<string, P>();
	let H = 0;
	let want: Map<string, number> | null = null;
	const layout = () => {
		H = 0;
		cols.forEach((col, ci) => {
			let y = PAD;
			for (const n of col) {
				const { L, R } = nodePorts.get(n.id)!;
				if (want?.has(n.id)) y = Math.max(y, want.get(n.id)!);
				const h = HEAD + Math.max(L.length, R.length, 1) * ROW + 6;
				pos.set(n.id, { x: colX[ci], w: colW[ci], y, h, L, R });
				y += h + GAPY;
			}
			H = Math.max(H, y);
		});
	};
	const portXY = (deviceId: string, port: string): [number, number, 'L' | 'R'] => {
		const P = pos.get(deviceId)!;
		let i = P.L.findIndex((p) => p.name === port);
		if (i >= 0) return [P.x, P.y + HEAD + i * ROW + ROW / 2, 'L'];
		i = P.R.findIndex((p) => p.name === port);
		return [P.x + P.w, P.y + HEAD + i * ROW + ROW / 2, 'R'];
	};
	layout();
	for (let pass = 0; pass < 4; pass++) {
		const order = cols.map((_, i) => (pass % 2 === 0 ? i : cols.length - 1 - i));
		for (const ci of order) {
			const raw = new Map(
				cols[ci].map((n) => {
					const ys = edges
						.filter((e) => e.s.deviceId === n.id || e.t.deviceId === n.id)
						.map((e) => {
							const o = e.s.deviceId === n.id ? e.t : e.s;
							return layer.get(o.deviceId) !== layer.get(n.id)
								? portXY(o.deviceId, o.port)[1]
								: null;
						})
						.filter((v): v is number => v !== null);
					return [n.id, ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : pos.get(n.id)!.y];
				})
			);
			const sortKey = new Map(
				cols[ci].map((n) => {
					const ch = chainInfo(n.id);
					return [n.id, (raw.get(ch.head) ?? raw.get(n.id)!) + ch.depth * 0.001];
				})
			);
			cols[ci].sort((a, b) => sortKey.get(a.id)! - sortKey.get(b.id)!);
			layout();
		}
	}
	want = new Map();
	cols.forEach((col, ci) => {
		if (ci === 0) return;
		for (const n of col) {
			const ys = edges
				.filter((e) => (e.s.deviceId === n.id || e.t.deviceId === n.id) && !e.chain)
				.map((e) => {
					const o = e.s.deviceId === n.id ? e.t : e.s;
					return layer.get(o.deviceId)! < layer.get(n.id)! ? portXY(o.deviceId, o.port)[1] : null;
				})
				.filter((v): v is number => v !== null);
			if (ys.length) want!.set(n.id, Math.min(...ys) - HEAD - ROW / 2);
		}
		layout();
	});
	const W = colX[cols.length - 1] + colW[cols.length - 1] + PAD;

	const flowEdges: FlowEdge[] = edges.map((e) => {
		const [x1, y1, s1] = portXY(e.s.deviceId, e.s.port);
		const [x2, y2, s2] = portXY(e.t.deviceId, e.t.port);
		const color = SIGNAL_COLORS[e.signal];
		if (
			e.chain &&
			layer.get(e.s.deviceId) === layer.get(e.t.deviceId) &&
			s1 === 'R' &&
			s2 === 'L'
		) {
			const A = pos.get(e.s.deviceId)!;
			const B = pos.get(e.t.deviceId)!;
			const gy = B.y > A.y ? A.y + A.h + GAPY / 2 : B.y - GAPY / 2;
			return {
				connectionId: e.c.id,
				d: `M${x1},${y1} H${x1 + 12} V${gy} H${x2 - 12} V${y2} H${x2}`,
				color,
				label: e.c.label,
				lx: x1 + 30,
				ly: gy
			};
		}
		const dx = Math.max(40, Math.abs(x2 - x1) / 2);
		const c1 = s1 === 'R' ? x1 + dx : x1 - dx;
		const c2 = s2 === 'L' ? x2 - dx : x2 + dx;
		return {
			connectionId: e.c.id,
			d: `M${x1},${y1} C${c1},${y1} ${c2},${y2} ${x2},${y2}`,
			color,
			label: e.c.label,
			lx: (x1 + x2) / 2,
			ly: (y1 + y2) / 2
		};
	});

	return {
		width: W,
		height: H + PAD,
		head: HEAD,
		row: ROW,
		nodes: nodes.map((n) => ({
			deviceId: n.id,
			...pos.get(n.id)!,
			left: pos.get(n.id)!.L,
			right: pos.get(n.id)!.R
		})),
		edges: flowEdges
	};
}

/** cm → "15 m", "2,5 m". */
export function formatMeters(lengthCm: number | null | undefined): string {
	if (!lengthCm) return '';
	return `${String(lengthCm / 100).replace('.', ',')} m`;
}
