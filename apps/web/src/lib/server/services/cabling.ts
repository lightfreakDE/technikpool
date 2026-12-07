import { prisma } from '#lib/server/auth.js';
import type { Prisma } from '#lib/prisma/client.js';
import { appError } from '#lib/errors.js';
import { roleAtLeast, ROLE_FOR } from '#lib/roles.js';
import { naturalCompare } from '#lib/sort.js';
import {
	analyzePlan,
	devicePorts,
	dmxAlign,
	freeDmxPorts,
	numberCables,
	type Plan,
	type PlanConnection,
	type PlanDevice
} from '#lib/cabling.js';
import { isSystemAdmin, orgRole, requireAuth, requireProductionRead } from './access.js';

// A production's cabling plan (Verkabelung). Reading follows the production
// (`requireProductionRead`); changing it takes MEMBER+ of the production's org
// or a place on its crew — the technician drawing the plan is usually crew.
// Nothing here books or moves a unit: the plan sits beside the bookings and
// links to them where a device is a booked unit.

const DEVICE_INCLUDE = {
	product: {
		select: {
			id: true,
			name: true,
			categoryId: true,
			imagePath: true,
			manufacturer: { select: { name: true } },
			ports: {
				orderBy: { sortOrder: 'asc' },
				select: {
					count: true,
					label: true,
					namePattern: true,
					signal: true,
					connector: { select: { name: true, family: true, gender: true, categoryId: true } }
				}
			},
			dmxModes: {
				orderBy: { sortOrder: 'asc' },
				select: { id: true, name: true, channels: true }
			}
		}
	},
	productionItem: {
		select: {
			id: true,
			asset: {
				select: {
					orgIndex: true,
					assetTag: true,
					organization: { select: { shortName: true, name: true } }
				}
			}
		}
	}
} satisfies Prisma.CablingDeviceInclude;

type DeviceRow = Prisma.CablingDeviceGetPayload<{ include: typeof DEVICE_INCLUDE }>;

export type CablingDeviceView = PlanDevice & {
	productId: string;
	productName: string;
	manufacturer: string | null;
	categoryId: string;
	imagePath: string | null;
	productionItemId: string | null;
	/** "#12" — the booked unit this device is, if any. */
	unitLabel: string | null;
	dmxModeId: string | null;
	/** Set by hand; else the mode's count is the footprint. */
	dmxChannels: number | null;
	dmxModes: { id: string; name: string; channels: number }[];
	sortOrder: number;
};

async function categoriesForPorts() {
	return prisma.category.findMany({ select: { id: true, cableInputGender: true } });
}

function unitLabel(item: DeviceRow['productionItem']): string | null {
	if (!item) return null;
	return `#${item.asset.orgIndex}`;
}

function jsonRecord<T>(value: Prisma.JsonValue, keep: (v: unknown) => v is T): Record<string, T> {
	const out: Record<string, T> = {};
	if (value && typeof value === 'object' && !Array.isArray(value)) {
		for (const [k, v] of Object.entries(value)) if (keep(v)) out[k] = v;
	}
	return out;
}
const isString = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isUniverse = (v: unknown): v is number =>
	typeof v === 'number' && Number.isInteger(v) && v > 0;

function deviceView(
	d: DeviceRow,
	categories: { id: string; cableInputGender: string | null }[]
): CablingDeviceView {
	const modes = d.product.dmxModes;
	const mode = modes.find((m) => m.id === d.dmxModeId) ?? modes[0] ?? null;
	return {
		id: d.id,
		name: d.name,
		areaId: d.areaId,
		ports: devicePorts(d.product.ports, d.product.categoryId, categories),
		footprint: d.dmxChannels ?? mode?.channels ?? 0,
		dmxUniverse: d.dmxUniverse,
		dmxAddress: d.dmxAddress,
		dmxLinkId: d.dmxLinkId,
		ip: d.ip,
		notes: d.notes,
		portLabels: jsonRecord(d.portLabels, isString),
		portUniverses: jsonRecord(d.portUniverses, isUniverse),
		productId: d.product.id,
		productName: d.product.name,
		manufacturer: d.product.manufacturer?.name ?? null,
		categoryId: d.product.categoryId,
		imagePath: d.product.imagePath,
		productionItemId: d.productionItemId,
		unitLabel: unitLabel(d.productionItem),
		dmxModeId: d.dmxModeId,
		dmxChannels: d.dmxChannels,
		dmxModes: modes,
		sortOrder: d.sortOrder
	};
}

function connectionView(c: {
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
}): PlanConnection {
	return {
		id: c.id,
		aDeviceId: c.aDeviceId,
		aPort: c.aPort,
		bDeviceId: c.bDeviceId,
		bPort: c.bPort,
		label: c.label,
		cableType: c.cableType,
		lengthCm: c.lengthCm,
		status: c.status,
		notes: c.notes
	};
}

/** Items that hold nothing and so have no place in a plan. */
const GONE = ['DECLINED', 'WITHDRAWN', 'CANCELLED'];

// ── Access ─────────────────────────────────────────────────────────────────

async function productionRef(productionId: string) {
	const p = await prisma.production.findUnique({
		where: { id: productionId },
		select: { id: true, organizationId: true, cancelledAt: true }
	});
	if (!p) appError(404, 'record_not_found');
	return p;
}

async function mayEdit(userId: string, production: { id: string; organizationId: string }) {
	if (await isSystemAdmin(userId)) return true;
	const role = await orgRole(userId, production.organizationId);
	if (role && roleAtLeast(role, ROLE_FOR.write)) return true;
	const crew = await prisma.productionCrew.findFirst({
		where: { productionId: production.id, userId },
		select: { id: true }
	});
	return !!crew;
}

/** The gate for every change; answers the production's id. */
export async function requireCablingWrite(productionId: string) {
	const user = await requireAuth();
	const production = await productionRef(productionId);
	if (!(await mayEdit(user.id, production))) appError(403, 'unauthorized');
	if (production.cancelledAt) appError(409, 'production_cancelled');
	return { user, production };
}

/** The production a cabling record belongs to, or 404. */
async function productionOf(model: 'area' | 'device' | 'connection', id: string): Promise<string> {
	const row =
		model === 'area'
			? await prisma.cablingArea.findUnique({ where: { id }, select: { productionId: true } })
			: model === 'device'
				? await prisma.cablingDevice.findUnique({ where: { id }, select: { productionId: true } })
				: await prisma.cablingConnection.findUnique({
						where: { id },
						select: { productionId: true }
					});
	if (!row) appError(404, 'record_not_found');
	return row.productionId;
}

export async function requireCablingWriteFor(model: 'area' | 'device' | 'connection', id: string) {
	const productionId = await productionOf(model, id);
	await requireCablingWrite(productionId);
	return productionId;
}

async function assertDevicesIn(productionId: string, ids: (string | null | undefined)[]) {
	const wanted = [...new Set(ids.filter((x): x is string => !!x))];
	if (!wanted.length) return;
	const n = await prisma.cablingDevice.count({ where: { id: { in: wanted }, productionId } });
	if (n !== wanted.length) appError(404, 'record_not_found');
}

// ── Reading ────────────────────────────────────────────────────────────────

export async function loadCabling(productionId: string) {
	const user = await requireAuth();
	const production = await prisma.production.findUnique({
		where: { id: productionId },
		select: {
			id: true,
			name: true,
			organizationId: true,
			startDate: true,
			endDate: true,
			venueName: true,
			cancelledAt: true,
			organization: { select: { name: true, shortName: true } }
		}
	});
	if (!production) appError(404, 'record_not_found');
	await requireProductionRead(production);

	const [categories, areas, devices, connections, universes, items] = await Promise.all([
		categoriesForPorts(),
		prisma.cablingArea.findMany({
			where: { productionId },
			orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
			select: { id: true, name: true, sortOrder: true }
		}),
		prisma.cablingDevice.findMany({
			where: { productionId },
			orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
			include: DEVICE_INCLUDE
		}),
		prisma.cablingConnection.findMany({
			where: { productionId },
			orderBy: [{ createdAt: 'asc' }]
		}),
		prisma.cablingUniverse.findMany({
			where: { productionId },
			orderBy: { number: 'asc' },
			select: { number: true, name: true, align: true }
		}),
		// Booked units with a panel that are not in the plan yet.
		prisma.productionItem.findMany({
			where: {
				productionId,
				status: { notIn: GONE },
				cablingDevices: { none: {} },
				asset: { product: { ports: { some: {} } } }
			},
			select: {
				id: true,
				asset: {
					select: {
						orgIndex: true,
						product: {
							select: {
								id: true,
								name: true,
								categoryId: true,
								manufacturer: { select: { name: true } }
							}
						}
					}
				}
			}
		})
	]);

	const views = devices.map((d) => deviceView(d, categories));
	views.sort((a, b) => a.sortOrder - b.sortOrder || naturalCompare(a.name, b.name));

	return {
		production: {
			id: production.id,
			name: production.name,
			organizationId: production.organizationId,
			organizationName: production.organization.shortName || production.organization.name,
			startDate: production.startDate,
			endDate: production.endDate,
			venueName: production.venueName,
			cancelled: production.cancelledAt !== null
		},
		canEdit: production.cancelledAt === null && (await mayEdit(user.id, production)),
		areas,
		devices: views,
		connections: connections.map(connectionView),
		universes,
		unplanned: items
			.map((i) => ({
				itemId: i.id,
				productId: i.asset.product.id,
				productName: i.asset.product.name,
				manufacturer: i.asset.product.manufacturer?.name ?? null,
				categoryId: i.asset.product.categoryId,
				unitLabel: `#${i.asset.orgIndex}`
			}))
			.sort(
				(a, b) =>
					naturalCompare(a.productName, b.productName) || naturalCompare(a.unitLabel, b.unitLabel)
			)
	};
}

export type CablingData = Awaited<ReturnType<typeof loadCabling>>;

/** Catalogue products with a panel, for adding a device that is not booked. */
export async function searchCablingProducts(search: string) {
	await requireAuth();
	const words = search.trim().split(/\s+/).filter(Boolean).slice(0, 5);
	const rows = await prisma.product.findMany({
		where: {
			ports: { some: {} },
			AND: words.map((w) => ({
				OR: [
					{ name: { contains: w, mode: 'insensitive' as const } },
					{ manufacturer: { name: { contains: w, mode: 'insensitive' as const } } }
				]
			}))
		},
		select: {
			id: true,
			name: true,
			categoryId: true,
			imagePath: true,
			manufacturer: { select: { name: true } },
			_count: { select: { ports: true } }
		},
		orderBy: { name: 'asc' },
		take: 25
	});
	return rows.map((r) => ({
		id: r.id,
		name: r.name,
		manufacturer: r.manufacturer?.name ?? null,
		categoryId: r.categoryId,
		imagePath: r.imagePath
	}));
}

// ── Areas ──────────────────────────────────────────────────────────────────

export async function saveArea(productionId: string, id: string | null, name: string) {
	const clean = name.trim().slice(0, 80);
	if (!clean) appError(400, 'cabling_name_required');
	if (id) {
		await prisma.cablingArea.update({ where: { id, productionId }, data: { name: clean } });
		return id;
	}
	const count = await prisma.cablingArea.count({ where: { productionId } });
	const row = await prisma.cablingArea.create({
		data: { productionId, name: clean, sortOrder: count },
		select: { id: true }
	});
	return row.id;
}

export async function moveArea(id: string, direction: -1 | 1) {
	const area = await prisma.cablingArea.findUniqueOrThrow({ where: { id } });
	const all = await prisma.cablingArea.findMany({
		where: { productionId: area.productionId },
		orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
		select: { id: true }
	});
	const ids = all.map((a) => a.id);
	const i = ids.indexOf(id);
	const j = i + direction;
	if (j < 0 || j >= ids.length) return;
	[ids[i], ids[j]] = [ids[j], ids[i]];
	await prisma.$transaction(
		ids.map((aid, k) => prisma.cablingArea.update({ where: { id: aid }, data: { sortOrder: k } }))
	);
}

export async function deleteArea(id: string) {
	await prisma.cablingArea.delete({ where: { id } });
}

// ── Devices ────────────────────────────────────────────────────────────────

/** `base`, else `base 2`, `base 3` … — whichever is free. */
export function nextDeviceName(taken: Set<string>, base: string): string {
	if (!taken.has(base)) return base;
	for (let n = 2; ; n++) {
		const name = `${base} ${n}`;
		if (!taken.has(name)) return name;
	}
}

export type NewDevice = {
	productId?: string | null;
	productionItemId?: string | null;
	name?: string | null;
	areaId?: string | null;
};

export async function addDevices(productionId: string, list: NewDevice[]) {
	const itemIds = list.map((d) => d.productionItemId).filter((x): x is string => !!x);
	const items = await prisma.productionItem.findMany({
		where: { id: { in: itemIds }, productionId },
		select: { id: true, asset: { select: { productId: true } } }
	});
	if (items.length !== new Set(itemIds).size) appError(404, 'record_not_found');
	const productOfItem = new Map(items.map((i) => [i.id, i.asset.productId]));

	const productIds = [
		...new Set(
			list.map((d) => (d.productionItemId ? productOfItem.get(d.productionItemId) : d.productId))
		)
	].filter((x): x is string => !!x);
	const products = await prisma.product.findMany({
		where: { id: { in: productIds } },
		select: { id: true, name: true, _count: { select: { ports: true } } }
	});
	if (products.length !== productIds.length) appError(404, 'record_not_found');
	for (const p of products) {
		if (p._count.ports === 0) appError(400, 'cabling_product_has_no_ports', [p.name]);
	}
	const productName = new Map(products.map((p) => [p.id, p.name]));

	const areaIds = [...new Set(list.map((d) => d.areaId).filter((x): x is string => !!x))];
	if (areaIds.length) {
		const n = await prisma.cablingArea.count({ where: { id: { in: areaIds }, productionId } });
		if (n !== areaIds.length) appError(404, 'record_not_found');
	}

	const existing = await prisma.cablingDevice.findMany({
		where: { productionId },
		select: { name: true, sortOrder: true }
	});
	const taken = new Set(existing.map((d) => d.name));
	let order = existing.reduce((m, d) => Math.max(m, d.sortOrder), -1) + 1;
	// Several of one product added together are numbered from 1.
	const perProduct = new Map<string, number>();
	for (const d of list) {
		const pid = d.productionItemId ? productOfItem.get(d.productionItemId)! : d.productId!;
		perProduct.set(pid, (perProduct.get(pid) ?? 0) + 1);
	}

	const data: Prisma.CablingDeviceCreateManyInput[] = [];
	for (const d of list) {
		const pid = d.productionItemId ? productOfItem.get(d.productionItemId)! : d.productId!;
		const base = productName.get(pid)!;
		let name = d.name?.trim().slice(0, 80);
		if (!name && (perProduct.get(pid) ?? 0) > 1) {
			for (let n = 1; !name; n++) if (!taken.has(`${base} ${n}`)) name = `${base} ${n}`;
		}
		name ||= nextDeviceName(taken, base);
		taken.add(name);
		data.push({
			productionId,
			productId: pid,
			productionItemId: d.productionItemId ?? null,
			areaId: d.areaId ?? null,
			name,
			sortOrder: order++
		});
	}
	await prisma.cablingDevice.createMany({ data });
}

export type DeviceChange = {
	name?: string;
	areaId?: string | null;
	notes?: string | null;
	ip?: string | null;
	dmxModeId?: string | null;
	dmxChannels?: number | null;
	dmxUniverse?: number | null;
	dmxAddress?: number | null;
	dmxLinkId?: string | null;
	productionItemId?: string | null;
};

export async function updateDevices(ids: string[], change: DeviceChange) {
	const devices = await prisma.cablingDevice.findMany({
		where: { id: { in: ids } },
		select: { id: true, productionId: true, productId: true }
	});
	if (devices.length !== ids.length) appError(404, 'record_not_found');
	const productionId = devices[0].productionId;
	if (devices.some((d) => d.productionId !== productionId))
		appError(400, 'cabling_mixed_productions');

	if (change.areaId) {
		const ok = await prisma.cablingArea.count({ where: { id: change.areaId, productionId } });
		if (!ok) appError(404, 'record_not_found');
	}
	if (change.dmxLinkId) await assertDevicesIn(productionId, [change.dmxLinkId]);
	if (change.dmxModeId) {
		const n = await prisma.dmxMode.count({
			where: { id: change.dmxModeId, productId: { in: devices.map((d) => d.productId) } }
		});
		// A mode belongs to one product; set it only on devices of that product.
		if (!n) appError(404, 'record_not_found');
	}
	if (change.productionItemId) {
		const n = await prisma.productionItem.count({
			where: { id: change.productionItemId, productionId }
		});
		if (!n) appError(404, 'record_not_found');
	}
	const name = change.name?.trim().slice(0, 80);
	const text = (v: string | null | undefined, max: number) =>
		v === undefined ? undefined : v?.trim() ? v.trim().slice(0, max) : null;
	const data: Prisma.CablingDeviceUncheckedUpdateManyInput = {
		...(name ? { name } : {}),
		...(change.areaId !== undefined ? { areaId: change.areaId } : {}),
		...(change.notes !== undefined ? { notes: text(change.notes, 2000) } : {}),
		...(change.ip !== undefined ? { ip: text(change.ip, 64) } : {}),
		...(change.dmxModeId !== undefined ? { dmxModeId: change.dmxModeId } : {}),
		...(change.dmxChannels !== undefined ? { dmxChannels: change.dmxChannels } : {}),
		...(change.dmxUniverse !== undefined ? { dmxUniverse: change.dmxUniverse } : {}),
		...(change.dmxAddress !== undefined ? { dmxAddress: change.dmxAddress } : {}),
		...(change.dmxLinkId !== undefined ? { dmxLinkId: change.dmxLinkId } : {}),
		...(change.productionItemId !== undefined ? { productionItemId: change.productionItemId } : {})
	};
	if (change.dmxLinkId) {
		// A device never shares its own address, and a link never chains.
		await prisma.cablingDevice.updateMany({
			where: { id: { in: ids.filter((i) => i !== change.dmxLinkId) } },
			data
		});
		await prisma.cablingDevice.updateMany({
			where: { dmxLinkId: { in: ids } },
			data: { dmxLinkId: change.dmxLinkId }
		});
		await prisma.cablingDevice.update({
			where: { id: change.dmxLinkId },
			data: { dmxLinkId: null }
		});
	} else {
		await prisma.cablingDevice.updateMany({ where: { id: { in: ids } }, data });
	}
	return productionId;
}

export async function setPortValue(
	id: string,
	field: 'portLabels' | 'portUniverses',
	port: string,
	value: string | number | null
) {
	await prisma.$transaction(async (tx) => {
		const d = await tx.cablingDevice.findUniqueOrThrow({
			where: { id },
			select: { portLabels: true, portUniverses: true }
		});
		const current = (
			d[field] && typeof d[field] === 'object' && !Array.isArray(d[field])
				? { ...(d[field] as Record<string, unknown>) }
				: {}
		) as Record<string, unknown>;
		if (value === null || value === '') delete current[port];
		else current[port] = typeof value === 'string' ? value.slice(0, 120) : value;
		await tx.cablingDevice.update({
			where: { id },
			data: { [field]: current as Prisma.InputJsonValue }
		});
	});
}

export async function deleteDevices(productionId: string, ids: string[]) {
	await prisma.cablingDevice.deleteMany({ where: { id: { in: ids }, productionId } });
}

export async function moveDevice(id: string, direction: -1 | 1) {
	const d = await prisma.cablingDevice.findUniqueOrThrow({ where: { id } });
	const all = await prisma.cablingDevice.findMany({
		where: { productionId: d.productionId, areaId: d.areaId },
		orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
		select: { id: true, sortOrder: true }
	});
	const i = all.findIndex((x) => x.id === id);
	const j = i + direction;
	if (j < 0 || j >= all.length) return;
	const a = all[i];
	const b = all[j];
	const [sa, sb] =
		a.sortOrder === b.sortOrder
			? [b.sortOrder + direction, a.sortOrder]
			: [b.sortOrder, a.sortOrder];
	await prisma.$transaction([
		prisma.cablingDevice.update({ where: { id: a.id }, data: { sortOrder: sa } }),
		prisma.cablingDevice.update({ where: { id: b.id }, data: { sortOrder: sb } })
	]);
}

// ── Connections ────────────────────────────────────────────────────────────

export type ConnectionInput = {
	aDeviceId: string;
	aPort: string;
	bDeviceId: string;
	bPort: string;
	label?: string | null;
	cableType?: string | null;
	lengthCm?: number | null;
	status?: string;
	notes?: string | null;
};

function connectionData(c: ConnectionInput) {
	if (c.aDeviceId === c.bDeviceId && c.aPort === c.bPort) appError(400, 'cabling_same_port');
	const text = (v: string | null | undefined, max: number) =>
		v === undefined ? undefined : v?.trim() ? v.trim().slice(0, max) : null;
	return {
		aDeviceId: c.aDeviceId,
		aPort: c.aPort.slice(0, 120),
		bDeviceId: c.bDeviceId,
		bPort: c.bPort.slice(0, 120),
		label: text(c.label, 40),
		cableType: text(c.cableType, 120),
		lengthCm: c.lengthCm,
		status: c.status,
		notes: text(c.notes, 2000)
	};
}

export async function saveConnection(
	productionId: string,
	id: string | null,
	input: ConnectionInput
) {
	await assertDevicesIn(productionId, [input.aDeviceId, input.bDeviceId]);
	const data = connectionData(input);
	if (id) {
		await prisma.cablingConnection.update({ where: { id, productionId }, data });
		return id;
	}
	const row = await prisma.cablingConnection.create({
		data: { ...data, productionId },
		select: { id: true }
	});
	return row.id;
}

export async function updateConnections(
	productionId: string,
	ids: string[],
	change: { status?: string; cableType?: string | null; lengthCm?: number | null }
) {
	await prisma.cablingConnection.updateMany({
		where: { id: { in: ids }, productionId },
		data: {
			...(change.status ? { status: change.status } : {}),
			...(change.cableType !== undefined
				? { cableType: change.cableType?.trim() ? change.cableType.trim().slice(0, 120) : null }
				: {}),
			...(change.lengthCm !== undefined ? { lengthCm: change.lengthCm } : {})
		}
	});
}

export async function deleteConnections(productionId: string, ids: string[]) {
	await prisma.cablingConnection.deleteMany({ where: { id: { in: ids }, productionId } });
}

/** The plan as the pure rules see it, for the commands that work on the whole. */
async function planOf(productionId: string): Promise<Plan> {
	const [categories, devices, connections, universes] = await Promise.all([
		categoriesForPorts(),
		prisma.cablingDevice.findMany({ where: { productionId }, include: DEVICE_INCLUDE }),
		prisma.cablingConnection.findMany({ where: { productionId } }),
		prisma.cablingUniverse.findMany({ where: { productionId } })
	]);
	return {
		devices: devices.map((d) => deviceView(d, categories)),
		connections: connections.map(connectionView),
		universes
	};
}

export async function numberConnections(productionId: string) {
	const labels = numberCables(await planOf(productionId));
	await prisma.$transaction(
		labels.map((l) =>
			prisma.cablingConnection.update({ where: { id: l.id }, data: { label: l.label } })
		)
	);
	return labels.length;
}

/**
 * Lay a DMX line: from the start device's free output (or the one named) into
 * the first device's input, from its free output into the next one's, and so
 * on. A device with no free input or output ends the line there.
 */
export async function layDmxChain(
	productionId: string,
	input: {
		startDeviceId: string;
		startPort?: string | null;
		deviceIds: string[];
		cableType?: string | null;
		lengthCm?: number | null;
	}
) {
	await assertDevicesIn(productionId, [input.startDeviceId, ...input.deviceIds]);
	const plan = await planOf(productionId);
	const { portUse } = analyzePlan(plan);
	const byId = new Map(plan.devices.map((d) => [d.id, d]));

	let fromDevice = byId.get(input.startDeviceId)!;
	let fromPort: string | null =
		input.startPort && fromDevice.ports.some((p) => p.name === input.startPort)
			? input.startPort
			: (fromDevice.ports
					.filter(
						(p) =>
							p.signal === 'dmx' &&
							p.dir !== 'in' &&
							!portUse.has(`${fromDevice.id}\u0000${p.name}`)
					)
					// An output that sends a universe is where a line starts.
					.sort(
						(a, b) =>
							Number(!fromDevice.portUniverses[a.name]) - Number(!fromDevice.portUniverses[b.name])
					)[0]?.name ?? null);
	const made: Prisma.CablingConnectionCreateManyInput[] = [];
	for (const id of input.deviceIds) {
		if (!fromPort) break;
		const d = byId.get(id);
		if (!d || d.id === fromDevice.id) continue;
		const { input: inPort } = freeDmxPorts(d, portUse);
		if (!inPort) break;
		made.push({
			productionId,
			aDeviceId: fromDevice.id,
			aPort: fromPort,
			bDeviceId: d.id,
			bPort: inPort.name,
			cableType: input.cableType?.trim() || null,
			lengthCm: input.lengthCm ?? null
		});
		// Taken now, for the next step's search.
		portUse.set(`${fromDevice.id}\u0000${fromPort}`, []);
		portUse.set(`${d.id}\u0000${inPort.name}`, []);
		fromDevice = d;
		fromPort = freeDmxPorts(d, portUse).output?.name ?? null;
	}
	if (made.length) await prisma.cablingConnection.createMany({ data: made });
	return made.length;
}

// ── Universes ──────────────────────────────────────────────────────────────

export async function saveUniverse(
	productionId: string,
	number: number,
	name: string | null,
	align: string
) {
	await prisma.cablingUniverse.upsert({
		where: { productionId_number: { productionId, number } },
		create: { productionId, number, name: name?.trim() || null, align: dmxAlign(align) },
		update: { name: name?.trim() || null, align: dmxAlign(align) }
	});
}
