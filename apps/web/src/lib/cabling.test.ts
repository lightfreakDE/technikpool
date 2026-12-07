import { describe, expect, it } from 'vitest';
import {
	alignNext,
	analyzePlan,
	cableSummary,
	connectCandidates,
	devicePorts,
	dmxChain,
	flowLayout,
	freeDmxPorts,
	numberCables,
	suggestCableType,
	type Plan,
	type PlanConnection,
	type PlanDevice,
	type PlanPort
} from './cabling.js';

const categories = [
	{ id: 'catg_light', cableInputGender: 'male' },
	{ id: 'catg_power', cableInputGender: 'male' }
];
const XLR3M = { name: 'XLR3 M', family: 'XLR3', gender: 'male' };
const XLR3F = { name: 'XLR3 F', family: 'XLR3', gender: 'female' };
const ETHERCON = { name: 'etherCON', family: 'RJ45' };

const dmxIn: PlanPort = {
	name: 'DMX In',
	signal: 'dmx',
	dir: 'in',
	connector: 'XLR3 M',
	family: 'xlr3'
};
const dmxOut: PlanPort = {
	name: 'DMX Out',
	signal: 'dmx',
	dir: 'out',
	connector: 'XLR3 F',
	family: 'xlr3'
};

function device(id: string, over: Partial<PlanDevice> = {}): PlanDevice {
	return {
		id,
		name: id,
		areaId: 'a1',
		ports: [],
		footprint: 0,
		dmxUniverse: null,
		dmxAddress: null,
		dmxLinkId: null,
		ip: null,
		notes: null,
		portLabels: {},
		portUniverses: {},
		...over
	};
}
function fixture(id: string, footprint: number, over: Partial<PlanDevice> = {}) {
	return device(id, { ports: [dmxIn, dmxOut], footprint, ...over });
}
let n = 0;
function cable(
	a: string,
	aPort: string,
	b: string,
	bPort: string,
	over: Partial<PlanConnection> = {}
): PlanConnection {
	return {
		id: `c${++n}`,
		aDeviceId: a,
		aPort,
		bDeviceId: b,
		bPort,
		label: null,
		cableType: 'DMX',
		lengthCm: 1000,
		status: 'planned',
		notes: null,
		...over
	};
}
const node = device('node', {
	ports: [
		{ name: 'DMX A', signal: 'dmx', dir: 'out', connector: 'XLR5 F', family: 'xlr5' },
		{ name: 'DMX B', signal: 'dmx', dir: 'out', connector: 'XLR5 F', family: 'xlr5' }
	],
	portUniverses: { 'DMX A': 1, 'DMX B': 2 }
});

describe('devicePorts', () => {
	it('names every port and reads the direction off the connector or the label', () => {
		const ports = devicePorts(
			[
				{ count: 1, label: 'DMX In', connector: { ...XLR3M }, signal: null },
				{ count: 1, label: 'DMX Out', connector: { ...XLR3F }, signal: null },
				{ count: 2, label: null, namePattern: 'In #', connector: XLR3F, signal: 'audio' },
				{ count: 1, label: 'AES50', namePattern: 'AES50 @', connector: ETHERCON, signal: 'aes50' }
			],
			'catg_light',
			categories
		);
		expect(ports.map((p) => [p.name, p.signal, p.dir])).toEqual([
			['DMX In', 'dmx', 'in'],
			['DMX Out', 'dmx', 'out'],
			['In 1', 'audio', 'in'],
			['In 2', 'audio', 'in'],
			['AES50 A', 'aes50', 'io']
		]);
		expect(ports[4].family).toBe('rj45');
	});

	it('keeps two lines of the same name apart', () => {
		const ports = devicePorts(
			[
				{ count: 1, label: 'DMX In', connector: XLR3M },
				{ count: 1, label: 'DMX In', connector: { name: 'XLR5 M', family: 'XLR5', gender: 'male' } }
			],
			'catg_light',
			categories
		);
		expect(ports.map((p) => p.name)).toEqual(['DMX In', 'DMX In (2)']);
	});
});

describe('alignNext', () => {
	it('lays addresses out on the chosen grid', () => {
		expect(alignNext('dense', 7)).toBe(7);
		expect(alignNext('x1_10', 7)).toBe(11);
		expect(alignNext('x1_10', 11)).toBe(11);
		expect(alignNext('x0_10', 7)).toBe(10);
		expect(alignNext('x1_100', 102)).toBe(201);
	});
});

describe('analyzePlan — DMX', () => {
	it('addresses fixtures in the order the cable reaches them', () => {
		const plan: Plan = {
			devices: [node, fixture('wash', 99), fixture('par1', 6), fixture('par2', 6)],
			connections: [
				cable('node', 'DMX A', 'wash', 'DMX In'),
				cable('wash', 'DMX Out', 'par1', 'DMX In'),
				cable('par1', 'DMX Out', 'par2', 'DMX In')
			],
			universes: []
		};
		const { dmx } = analyzePlan(plan);
		expect(dmx.fixtures.get('wash')).toMatchObject({ universe: 1, address: 1, via: 'cable' });
		expect(dmx.fixtures.get('par1')?.address).toBe(100);
		expect(dmx.fixtures.get('par2')?.address).toBe(106);
		expect(dmx.universes[0]).toMatchObject({ number: 1, used: 111, maxEnd: 111 });
	});

	it('finds the chain from the cable even when it was drawn backwards', () => {
		const plan: Plan = {
			devices: [node, fixture('par', 6)],
			connections: [cable('par', 'DMX In', 'node', 'DMX B')],
			universes: []
		};
		expect(analyzePlan(plan).dmx.fixtures.get('par')).toMatchObject({ universe: 2, address: 1 });
	});

	it('respects a pinned address and the grid', () => {
		const plan: Plan = {
			devices: [node, fixture('a', 6, { dmxAddress: 1 }), fixture('b', 6), fixture('c', 6)],
			connections: [
				cable('node', 'DMX A', 'b', 'DMX In'),
				cable('b', 'DMX Out', 'a', 'DMX In'),
				cable('a', 'DMX Out', 'c', 'DMX In')
			],
			universes: [{ number: 1, name: null, align: 'x1_10' }]
		};
		const f = analyzePlan(plan).dmx.fixtures;
		expect(f.get('a')).toMatchObject({ address: 1, pinned: true });
		expect(f.get('b')?.address).toBe(11);
		expect(f.get('c')?.address).toBe(21);
	});

	it('reports a full universe, an overlap and a nearly full one', () => {
		const full: Plan = {
			devices: [node, fixture('w1', 300), fixture('w2', 300)],
			connections: [cable('node', 'DMX A', 'w1', 'DMX In'), cable('w1', 'DMX Out', 'w2', 'DMX In')],
			universes: []
		};
		const issues = analyzePlan(full).issues.map((i) => i.code);
		expect(issues).toContain('dmx_full');

		const overlap: Plan = {
			devices: [node, fixture('a', 10, { dmxAddress: 1 }), fixture('b', 10, { dmxAddress: 5 })],
			connections: [cable('node', 'DMX A', 'a', 'DMX In'), cable('a', 'DMX Out', 'b', 'DMX In')],
			universes: []
		};
		expect(analyzePlan(overlap).issues.map((i) => i.code)).toContain('dmx_overlap');

		const nearly: Plan = {
			devices: [node, fixture('big', 480)],
			connections: [cable('node', 'DMX A', 'big', 'DMX In')],
			universes: []
		};
		expect(analyzePlan(nearly).issues.find((i) => i.code === 'dmx_nearly_full')?.params).toEqual([
			1, 94
		]);
	});

	it('lets linked blinders share one address and counts it once', () => {
		const plan: Plan = {
			devices: [node, fixture('b1', 4), fixture('b2', 4, { dmxLinkId: 'b1' }), fixture('par', 6)],
			connections: [
				cable('node', 'DMX A', 'b1', 'DMX In'),
				cable('b1', 'DMX Out', 'b2', 'DMX In'),
				cable('b2', 'DMX Out', 'par', 'DMX In')
			],
			universes: []
		};
		const { dmx, issues } = analyzePlan(plan);
		expect(dmx.fixtures.get('b2')?.address).toBe(1);
		expect(dmx.fixtures.get('par')?.address).toBe(5);
		expect(dmx.universes[0].used).toBe(10);
		expect(issues.filter((i) => i.level === 'error')).toEqual([]);
	});

	it('warns about a fixture that no line reaches, and takes a hand-set universe', () => {
		const plan: Plan = {
			devices: [fixture('lonely', 6), fixture('wireless', 6, { dmxUniverse: 3 })],
			connections: [],
			universes: []
		};
		const { dmx, issues } = analyzePlan(plan);
		expect(issues.map((i) => i.code)).toEqual(['dmx_no_universe']);
		expect(dmx.fixtures.get('wireless')).toMatchObject({ universe: 3, via: 'manual', address: 1 });
	});
});

describe('analyzePlan — cables', () => {
	it('finds wrong signals, out to out, double use, adapters and missing types', () => {
		const desk = device('desk', {
			ports: [
				{ name: 'Main L', signal: 'audio', dir: 'out', connector: 'XLR3 M', family: 'xlr3' },
				{ name: 'In 1', signal: 'audio', dir: 'in', connector: 'XLR3 F', family: 'xlr3' }
			]
		});
		const amp = device('amp', {
			ports: [
				{ name: 'In A', signal: 'audio', dir: 'in', connector: 'XLR3 F', family: 'xlr3' },
				{ name: 'Out', signal: 'audio', dir: 'out', connector: 'XLR3 M', family: 'xlr3' }
			]
		});
		const plan: Plan = {
			devices: [desk, amp, node, fixture('par', 6)],
			connections: [
				cable('desk', 'Main L', 'amp', 'In A', { cableType: 'XLR' }),
				cable('desk', 'Main L', 'amp', 'Out', { cableType: '' }),
				cable('desk', 'In 1', 'par', 'DMX Out'),
				cable('node', 'DMX A', 'par', 'DMX In')
			],
			universes: []
		};
		const codes = analyzePlan(plan).issues.map((i) => i.code);
		expect(codes).toEqual(
			expect.arrayContaining([
				'out_to_out',
				'port_double',
				'signal_mismatch',
				'adapter_needed',
				'cable_type_missing'
			])
		);
	});

	it('finds duplicate and broken IP addresses and open points', () => {
		const plan: Plan = {
			devices: [
				device('a', { ip: '10.0.0.1' }),
				device('b', { ip: '10.0.0.1' }),
				device('c', { ip: '10.0.0.300', areaId: null, notes: 'Funk ??' })
			],
			connections: [],
			universes: []
		};
		const codes = analyzePlan(plan).issues.map((i) => i.code);
		expect(codes).toEqual(['ip_duplicate', 'ip_invalid', 'no_area', 'open_point']);
	});
});

describe('helpers', () => {
	const plan: Plan = {
		devices: [node, fixture('p1', 6), fixture('p2', 6), fixture('p3', 6)],
		connections: [cable('node', 'DMX A', 'p1', 'DMX In'), cable('p1', 'DMX Out', 'p2', 'DMX In')],
		universes: []
	};

	it('offers matching free ports to connect to', () => {
		const { portUse } = analyzePlan(plan);
		const c = connectCandidates(plan, portUse, 'p2', 'DMX Out');
		expect(c.map((x) => `${x.deviceId} ${x.port.name}`)).toEqual(['p3 DMX In']);
		const fromNode = connectCandidates(plan, portUse, 'node', 'DMX B');
		expect(fromNode.map((x) => [x.deviceId, x.adapter])).toEqual([['p3', true]]);
	});

	it('follows a DMX line', () => {
		expect(dmxChain(plan, 'node', 'DMX A').map((s) => [s.deviceId, s.inPort, s.outPort])).toEqual([
			['p1', 'DMX In', 'DMX Out'],
			['p2', 'DMX In', null]
		]);
	});

	it('knows the free DMX ports of a device', () => {
		const { portUse } = analyzePlan(plan);
		expect(freeDmxPorts(plan.devices[2], portUse)).toEqual({ input: null, output: dmxOut });
		expect(freeDmxPorts(plan.devices[3], portUse)).toEqual({ input: dmxIn, output: dmxOut });
	});

	it('numbers cables per department and continues after the highest', () => {
		const p: Plan = {
			devices: plan.devices,
			connections: [
				cable('node', 'DMX A', 'p1', 'DMX In', { label: 'L4' }),
				cable('p1', 'DMX Out', 'p2', 'DMX In', { id: 'x' })
			],
			universes: []
		};
		expect(numberCables(p)).toEqual([{ id: 'x', label: 'L5' }]);
	});

	it('suggests a cable and sums them up', () => {
		expect(suggestCableType(dmxIn, dmxOut)).toBe('XLR3');
		expect(suggestCableType(node.ports[0], dmxIn)).toBe('XLR5 → XLR3');
		expect(cableSummary(plan.connections)).toEqual([
			{ cableType: 'DMX', lengthCm: 1000, count: 2 }
		]);
	});

	it('lays out the signal flow with a DMX line in one column', () => {
		const layout = flowLayout(plan, 'light', () => '')!;
		expect(layout.nodes).toHaveLength(3);
		const x = (id: string) => layout.nodes.find((n) => n.deviceId === id)!.x;
		expect(x('p1')).toBe(x('p2'));
		expect(x('node')).toBeLessThan(x('p1'));
		expect(flowLayout(plan, 'sound', () => '')).toBeNull();
	});
});
