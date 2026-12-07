// What the cabling page's tabs share: the plan as the pure rules see it, and
// small lookups over it. Plain `.ts` — nothing here is interface copy.

import {
	analyzePlan,
	connectCandidates,
	suggestCableType,
	type Analysis,
	type Plan,
	type PlanPort
} from '#lib/cabling.js';
import { saveCablingConnection } from '#lib/remote/cabling.remote.js';
import type { PortSignal } from '#lib/ports.js';
import type { CablingData, CablingDeviceView } from '#lib/server/services/cabling.js';

export type { CablingData, CablingDeviceView };

export type View = {
	data: CablingData;
	plan: Plan;
	analysis: Analysis;
	byId: Map<string, CablingDeviceView>;
	areaName: (id: string | null) => string;
};

export function buildView(data: CablingData, noArea: string): View {
	const plan: Plan = {
		devices: data.devices,
		connections: data.connections,
		universes: data.universes
	};
	const areas = new Map(data.areas.map((a) => [a.id, a.name]));
	return {
		data,
		plan,
		analysis: analyzePlan(plan),
		byId: new Map(data.devices.map((d) => [d.id, d])),
		areaName: (id) => (id ? (areas.get(id) ?? noArea) : noArea)
	};
}

export type Focus = { kind: 'device' | 'connection' | 'universe'; ids: string[] } | null;

export const endKey = (deviceId: string, port: string) => `${deviceId}\u0000${port}`;

export function splitEndKey(key: string): { deviceId: string; port: string } {
	const [deviceId, port] = key.split('\u0000');
	return { deviceId, port };
}

export function portOf(view: View, deviceId: string, port: string): PlanPort | undefined {
	return view.byId.get(deviceId)?.ports.find((p) => p.name === port);
}

/** "Pult · In 3" */
export function endText(view: View, deviceId: string, port: string): string {
	const d = view.byId.get(deviceId);
	return d ? `${d.name} · ${port}` : `? · ${port}`;
}

/** The other end of the cable on a port, if one is plugged in. */
export function otherEnd(view: View, deviceId: string, port: string) {
	const list = view.analysis.portUse.get(endKey(deviceId, port));
	if (!list?.length) return null;
	const c = list[0];
	const mine = c.aDeviceId === deviceId && c.aPort === port;
	return {
		connection: c,
		deviceId: mine ? c.bDeviceId : c.aDeviceId,
		port: mine ? c.bPort : c.aPort,
		count: list.length
	};
}

/** Metres as typed ("2,5", "15 m") → cm, or null. */
export function parseMeters(input: string): number | null {
	const m = input.trim().replace(',', '.').replace(/\s*m$/i, '');
	if (!m) return null;
	const n = Number(m);
	return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
}

export function metersInput(lengthCm: number | null): string {
	return lengthCm ? String(lengthCm / 100).replace('.', ',') : '';
}

/** A free port offered as the far end of a new cable. */
export type Candidate = {
	key: string;
	deviceId: string;
	device: string;
	port: string;
	area: string;
	label: string;
	signal: PortSignal;
	adapter: boolean;
};

export function candidatesFor(view: View, deviceId: string, port: string): Candidate[] {
	return connectCandidates(view.plan, view.analysis.portUse, deviceId, port).map((c) => {
		const d = view.byId.get(c.deviceId)!;
		return {
			key: endKey(c.deviceId, c.port.name),
			deviceId: c.deviceId,
			device: d.name,
			port: c.port.name,
			area: d.areaId ? view.areaName(d.areaId) : '',
			label: d.portLabels[c.port.name] ?? '',
			signal: c.port.signal,
			adapter: c.adapter
		};
	});
}

/** Cable one port to another, with the cable type the two connectors suggest. */
export function connect(
	view: View,
	productionId: string,
	a: { deviceId: string; port: string },
	b: { deviceId: string; port: string }
) {
	return saveCablingConnection({
		productionId,
		id: null,
		aDeviceId: a.deviceId,
		aPort: a.port,
		bDeviceId: b.deviceId,
		bPort: b.port,
		cableType:
			suggestCableType(portOf(view, a.deviceId, a.port), portOf(view, b.deviceId, b.port)) || null
	});
}
