import { query, command } from '$app/server';
import * as v from 'valibot';
import { CONNECTION_STATUSES, DMX_ALIGN_MODES } from '#lib/cabling.js';
import {
	addDevices,
	deleteArea,
	deleteConnections,
	deleteDevices,
	layDmxChain,
	loadCabling,
	moveArea,
	moveDevice,
	numberConnections,
	requireCablingWrite,
	requireCablingWriteFor,
	saveArea,
	saveConnection,
	saveUniverse,
	searchCablingProducts as searchProducts,
	setPortValue,
	updateConnections,
	updateDevices
} from '#lib/server/services/cabling.js';

// The web's door to a production's cabling plan; rules in services/cabling.ts
// and #lib/cabling.ts. One query holds the whole plan, every command refreshes
// it — a plan is one production's worth of rows, not a heavy list.

const id = v.pipe(v.string(), v.minLength(1));
const optText = (max: number) => v.optional(v.nullable(v.pipe(v.string(), v.maxLength(max))));
const optInt = (min: number, max: number) =>
	v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max))));

export const getCabling = query(id, (productionId) => loadCabling(productionId));

export const searchCablingProducts = query(v.pipe(v.string(), v.maxLength(100)), (search) =>
	searchProducts(search)
);

// ── Areas ──────────────────────────────────────────────────────────────────

export const saveCablingArea = command(
	v.object({ productionId: id, id: v.nullable(id), name: v.pipe(v.string(), v.maxLength(80)) }),
	async ({ productionId, id: areaId, name }) => {
		if (areaId) {
			const pid = await requireCablingWriteFor('area', areaId);
			if (pid !== productionId) await requireCablingWrite(pid);
		} else {
			await requireCablingWrite(productionId);
		}
		const saved = await saveArea(productionId, areaId, name);
		getCabling(productionId).refresh();
		return saved;
	}
);

export const moveCablingArea = command(
	v.object({ id, direction: v.picklist([-1, 1]) }),
	async ({ id: areaId, direction }) => {
		const productionId = await requireCablingWriteFor('area', areaId);
		await moveArea(areaId, direction);
		getCabling(productionId).refresh();
	}
);

export const deleteCablingArea = command(id, async (areaId) => {
	const productionId = await requireCablingWriteFor('area', areaId);
	await deleteArea(areaId);
	getCabling(productionId).refresh();
});

// ── Devices ────────────────────────────────────────────────────────────────

export const addCablingDevices = command(
	v.object({
		productionId: id,
		devices: v.pipe(
			v.array(
				v.object({
					productId: v.optional(v.nullable(id)),
					productionItemId: v.optional(v.nullable(id)),
					name: optText(80),
					areaId: v.optional(v.nullable(id))
				})
			),
			v.minLength(1),
			v.maxLength(500)
		)
	}),
	async ({ productionId, devices }) => {
		await requireCablingWrite(productionId);
		await addDevices(productionId, devices);
		getCabling(productionId).refresh();
	}
);

export const updateCablingDevices = command(
	v.object({
		ids: v.pipe(v.array(id), v.minLength(1), v.maxLength(500)),
		name: v.optional(v.pipe(v.string(), v.maxLength(80))),
		areaId: v.optional(v.nullable(id)),
		notes: optText(2000),
		ip: optText(64),
		dmxModeId: v.optional(v.nullable(id)),
		dmxChannels: optInt(1, 512),
		dmxUniverse: optInt(1, 32768),
		dmxAddress: optInt(1, 512),
		dmxLinkId: v.optional(v.nullable(id)),
		productionItemId: v.optional(v.nullable(id))
	}),
	async ({ ids, ...change }) => {
		const productionId = await requireCablingWriteFor('device', ids[0]);
		await updateDevices(ids, change);
		getCabling(productionId).refresh();
	}
);

export const setCablingPortLabel = command(
	v.object({
		id,
		port: v.pipe(v.string(), v.maxLength(120)),
		label: v.pipe(v.string(), v.maxLength(120))
	}),
	async ({ id: deviceId, port, label }) => {
		const productionId = await requireCablingWriteFor('device', deviceId);
		await setPortValue(deviceId, 'portLabels', port, label.trim() || null);
		getCabling(productionId).refresh();
	}
);

export const setCablingPortUniverse = command(
	v.object({ id, port: v.pipe(v.string(), v.maxLength(120)), universe: optInt(1, 32768) }),
	async ({ id: deviceId, port, universe }) => {
		const productionId = await requireCablingWriteFor('device', deviceId);
		await setPortValue(deviceId, 'portUniverses', port, universe ?? null);
		getCabling(productionId).refresh();
	}
);

export const moveCablingDevice = command(
	v.object({ id, direction: v.picklist([-1, 1]) }),
	async ({ id: deviceId, direction }) => {
		const productionId = await requireCablingWriteFor('device', deviceId);
		await moveDevice(deviceId, direction);
		getCabling(productionId).refresh();
	}
);

export const deleteCablingDevices = command(
	v.pipe(v.array(id), v.minLength(1), v.maxLength(500)),
	async (ids) => {
		const productionId = await requireCablingWriteFor('device', ids[0]);
		await deleteDevices(productionId, ids);
		getCabling(productionId).refresh();
	}
);

// ── Connections ────────────────────────────────────────────────────────────

const connectionFields = {
	aDeviceId: id,
	aPort: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
	bDeviceId: id,
	bPort: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
	label: optText(40),
	cableType: optText(120),
	lengthCm: optInt(1, 1_000_000),
	status: v.optional(v.picklist(CONNECTION_STATUSES)),
	notes: optText(2000)
};

export const saveCablingConnection = command(
	v.object({ productionId: id, id: v.nullable(id), ...connectionFields }),
	async ({ productionId, id: connectionId, ...input }) => {
		await requireCablingWrite(productionId);
		const saved = await saveConnection(productionId, connectionId, input);
		getCabling(productionId).refresh();
		return saved;
	}
);

export const updateCablingConnections = command(
	v.object({
		productionId: id,
		ids: v.pipe(v.array(id), v.minLength(1), v.maxLength(2000)),
		status: v.optional(v.picklist(CONNECTION_STATUSES)),
		cableType: optText(120),
		lengthCm: optInt(1, 1_000_000)
	}),
	async ({ productionId, ids, ...change }) => {
		await requireCablingWrite(productionId);
		await updateConnections(productionId, ids, change);
		getCabling(productionId).refresh();
	}
);

export const deleteCablingConnections = command(
	v.object({ productionId: id, ids: v.pipe(v.array(id), v.minLength(1), v.maxLength(2000)) }),
	async ({ productionId, ids }) => {
		await requireCablingWrite(productionId);
		await deleteConnections(productionId, ids);
		getCabling(productionId).refresh();
	}
);

export const numberCablingConnections = command(id, async (productionId) => {
	await requireCablingWrite(productionId);
	const n = await numberConnections(productionId);
	getCabling(productionId).refresh();
	return n;
});

export const layCablingDmxChain = command(
	v.object({
		productionId: id,
		startDeviceId: id,
		startPort: optText(120),
		deviceIds: v.pipe(v.array(id), v.minLength(1), v.maxLength(500)),
		cableType: optText(120),
		lengthCm: optInt(1, 1_000_000)
	}),
	async ({ productionId, ...input }) => {
		await requireCablingWrite(productionId);
		const n = await layDmxChain(productionId, input);
		getCabling(productionId).refresh();
		return n;
	}
);

// ── Universes ──────────────────────────────────────────────────────────────

export const saveCablingUniverse = command(
	v.object({
		productionId: id,
		number: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(32768)),
		name: optText(80),
		align: v.picklist(DMX_ALIGN_MODES)
	}),
	async ({ productionId, number, name, align }) => {
		await requireCablingWrite(productionId);
		await saveUniverse(productionId, number, name ?? null, align);
		getCabling(productionId).refresh();
	}
);
