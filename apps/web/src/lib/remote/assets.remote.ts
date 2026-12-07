import { naturalCompare } from '#lib/sort.js';
import { query, command, requested } from '$app/server';
import { prisma } from '#lib/server/auth.js';
import type { Prisma } from '#lib/prisma/client.js';
import * as v from 'valibot';
import { ORG_SUMMARY_SELECT } from '#lib/server/services/org-summary.js';
import { NO_TIMESTAMPS, shareRepeated } from '#lib/server/services/share-repeated.js';
import { getNextAssetTag, getOrgEquipmentValue } from './orgs.remote';
import type { AccessoryDetachedData, FieldChange } from '#lib/types/asset-transaction.js';
import {
	isSystemAdmin,
	productionVisibility,
	readableOrgIds,
	readsOrgRecords,
	requireAuth,
	requireOrgInventory,
	requireOrgWrite,
	requireSystemAdmin,
	scopedOrgIds,
	userOrgIds,
	visibleProductionIds,
	visibleProductionName,
	writableOrgIds
} from '#lib/server/services/access.js';
import { assertProductNameFree } from '#lib/server/services/product-name.js';
import { tagAllocator } from '#lib/server/services/tag-counter.js';
import {
	assetsWithSerial,
	bundleCaseOf,
	kitHoldingTag
} from '#lib/server/services/asset-lookup.js';
import { logCatalogChange } from '#lib/server/services/catalog-log.js';
import {
	ACTIVE_ASSET_WHERE,
	ASSET_STATUSES,
	BOOKABLE_ASSET_WHERE,
	isRetiredStatus,
	RETIRED_ASSET_WHERE
} from '#lib/asset-status.js';
import { bundleCaseUnit, bundleNumber, extraCases } from '#lib/bundle-case.js';
import { syncAccessories } from '#lib/server/services/accessories.js';
import { accessoryIdsFor, kitName, logKitMoves } from '#lib/server/services/bundle-history.js';
import {
	addToBundle,
	assertBundleTagAvailable,
	createBundle,
	moveBundleIntoBundle,
	removeBundleFromBundle,
	removeUnitFromBundle
} from '#lib/server/services/bundles.js';
import { CHECKED_OUT_TO_INCLUDE, checkedOutTo } from '#lib/server/services/checked-out-to.js';
import { canPlaceAt, placeableLocationWhere } from '#lib/server/services/locations.js';
import {
	assetImageForRead,
	bundleImageForRead,
	ensureAssetImage,
	ensureBundleImage,
	redrawPreviewsOf
} from '#lib/server/services/bundle-image.js';
import { assertAdditionsFitType, bundleTypeSpec } from '#lib/server/services/bundle-spec.js';
import {
	CABLE_TYPE_DEFAULTS,
	CABLE_TYPE_SUGGESTIONS,
	isCable,
	normalizeCable,
	normalizeWays,
	waysKey,
	type CableInput,
	type CableWayAttrs
} from '#lib/cable.js';
import { connectorSlug, ensureConnectors } from '#lib/server/services/connectors.js';
import {
	CABLE_ENDS,
	CABLE_WAYS,
	assetWithCableNames,
	withCableNames,
	withEndNames,
	withProductCableNames
} from '#lib/server/services/cable-ends.js';
import { PORT_REQUIREMENTS, PORT_SIGNALS } from '#lib/ports.js';
import { getConnectors, getConnectorUsage } from '#lib/remote/connectors.remote.js';
import { getKnownAddresses } from '#lib/remote/addresses.remote.js';
import { refreshEquipmentViews, type EquipmentChange } from './equipment-views';
import { initialInspection } from '#lib/server/services/inspections.js';
import {
	ASSET_ORDER_BY,
	COMMITTED_ITEM_STATUSES,
	STOCK_UNIT_SELECT,
	assetLabel,
	attachStockUnit,
	createAccessoryRecord,
	createUnitsInTx,
	kitForNewUnits,
	stockPool,
	type AccessoryParent,
	type AssetTx,
	type StockUnit
} from '#lib/server/services/asset-create.js';
import { appError } from '#lib/errors.js';
import { productLabel, withCaption } from '#lib/product-label.js';
import {
	mergeManufacturers as mergeManufacturersRecord,
	updateManufacturer as updateManufacturerRecord
} from '#lib/server/services/manufacturers.js';
import {
	createProduct as createProductRecord,
	deleteProduct as deleteProductRecord,
	mergeProducts as mergeProductsRecord,
	revertCatalogChange as revertCatalogChangeRecord,
	setProductPorts as setProductPortsRecord,
	setProductDmxModes as setProductDmxModesRecord,
	updateCategory as updateCategoryRecord,
	updateProduct as updateProductRecord
} from '#lib/server/services/products.js';

async function ensureBundleImageWithoutBreakingRead(
	bundle: Parameters<typeof ensureBundleImage>[0]
) {
	try {
		return await ensureBundleImage(bundle);
	} catch (cause) {
		// Inventory must remain usable during an object-store outage. A later read
		// retries because the fingerprint was not persisted.
		console.error(`Could not refresh generated image for bundle "${bundle.id}":`, cause);
		return bundle.imagePath;
	}
}

// What a listing or a detail page needs to know about an asset's place in the
// accessory tree: who it hangs off, and what hangs off it. The parent is a thin
// label (the row links to it); the accessories are full rows, because they are
// rendered as sub-lines wherever their parent appears.
const PARENT_SELECT = {
	select: {
		id: true,
		assetTag: true,
		product: { select: { name: true, manufacturer: { select: { name: true } } } }
	}
} as const;

// Which products a bundle type is built around. Loaded wherever a preview may
// be drawn, because the answer is part of the picture — see bundle-image.ts.
const FEATURED_PRODUCTS_SELECT = { select: { id: true } } as const;

// A unit's product, maker, category and shelf as a list carries them: without
// the timestamps no list shows. See `shareRepeated` for the other half.
const LIST_PRODUCT = {
	omit: NO_TIMESTAMPS,
	include: {
		manufacturer: { omit: NO_TIMESTAMPS },
		category: { omit: NO_TIMESTAMPS },
		...CABLE_ENDS
	}
} as const;
const LIST_LOCATION = { omit: NO_TIMESTAMPS } as const;

const ACCESSORIES_INCLUDE = {
	where: ACTIVE_ASSET_WHERE,
	include: {
		product: LIST_PRODUCT
	},
	orderBy: ASSET_ORDER_BY
} as const;

/**
 * Of these orgs, the ones whose prices the user may see: not the ones they are
 * only a DEVICE_VIEWER of. A system admin sees every org's.
 */
async function priceVisibleOrgIds(userId: string, orgIds: string[]) {
	if (await isSystemAdmin(userId)) return orgIds;
	const readable = new Set(await readableOrgIds(userId));
	return orgIds.filter((id) => readable.has(id));
}

/** A bundle's price with the ones the user may not see taken out — see `priceVisibleOrgIds`. */
function maskBundlePrice<T extends { netPurchasePrice: unknown }>(
	bundle: T,
	organizationId: string,
	visible: string[]
): T {
	return visible.includes(organizationId) ? bundle : { ...bundle, netPurchasePrice: null };
}

export const getAssets = query(v.optional(v.string()), async (organizationId?: string) => {
	const user = await requireAuth();
	const queryOrgIds = await scopedOrgIds(user.id, organizationId);

	const assets = await prisma.asset.findMany({
		where: { organizationId: { in: queryOrgIds }, ...ACTIVE_ASSET_WHERE },
		include: {
			product: LIST_PRODUCT,
			location: LIST_LOCATION,
			organization: { select: ORG_SUMMARY_SELECT },
			bundle: {
				select: { id: true, imagePath: true, template: { select: { name: true, caption: true } } }
			},
			parent: PARENT_SELECT,
			accessories: ACCESSORIES_INCLUDE,
			...CHECKED_OUT_TO_INCLUDE
		},
		orderBy: ASSET_ORDER_BY
	});
	// Stale previews are redrawn behind the read — see `assetImageForRead`.
	for (const asset of assets) assetImageForRead(asset);
	const withCheckedOutTo = checkedOutTo(await productionVisibility(user.id));
	// One object per product, shelf and org, however many units name it.
	return shareRepeated(assets.map((asset) => withCheckedOutTo(assetWithCableNames(asset))));
});

/**
 * The active units of one product, for its page. `getAssets` is scoped to the
 * user's orgs even for a system admin, which is right for the Devices list and
 * wrong here: an admin looking at a product is asking who holds it, across the
 * whole install. Everyone else sees exactly what `getAssets` would give them.
 */
export const getProductUnits = query(v.string(), async (productId: string) => {
	const user = await requireAuth();
	const systemAdmin = await isSystemAdmin(user.id);

	const assets = await prisma.asset.findMany({
		where: {
			productId,
			...(systemAdmin ? {} : { organizationId: { in: await userOrgIds(user.id) } }),
			...ACTIVE_ASSET_WHERE
		},
		include: {
			organization: { select: ORG_SUMMARY_SELECT },
			location: true,
			bundle: {
				select: { id: true, imagePath: true, template: { select: { name: true, caption: true } } }
			},
			parent: PARENT_SELECT,
			...CHECKED_OUT_TO_INCLUDE
		},
		orderBy: [{ organization: { name: 'asc' } }, ...ASSET_ORDER_BY]
	});
	return assets.map(checkedOutTo(await productionVisibility(user.id)));
});

/**
 * Sold and decommissioned units, which `getAssets` deliberately leaves out.
 * Kept as its own query rather than a flag on `getAssets` so the two caches
 * stay separate — a refresh after a status change invalidates both.
 */
export const getRetiredAssets = query(v.optional(v.string()), async (organizationId?: string) => {
	const user = await requireAuth();
	const queryOrgIds = await scopedOrgIds(user.id, organizationId);

	const assets = await prisma.asset.findMany({
		where: { organizationId: { in: queryOrgIds }, ...RETIRED_ASSET_WHERE },
		include: {
			product: LIST_PRODUCT,
			location: LIST_LOCATION,
			organization: { select: ORG_SUMMARY_SELECT },
			bundle: {
				select: { id: true, imagePath: true, template: { select: { name: true, caption: true } } }
			},
			// Retiring detaches in both directions, so these are always empty here —
			// they are included so the two listings stay one shape for the page that
			// renders both.
			parent: PARENT_SELECT,
			accessories: ACCESSORIES_INCLUDE
		},
		orderBy: ASSET_ORDER_BY
	});
	// A retired unit can't be out, so it is never checked out to anything.
	return shareRepeated(
		assets.map((asset) => ({ ...assetWithCableNames(asset), checkedOutTo: null }))
	);
});

export const getAsset = query(v.string(), async (assetId: string) => {
	const user = await requireAuth();
	const orgIds = await userOrgIds(user.id);
	const systemAdmin = await isSystemAdmin(user.id);

	const asset = await prisma.asset.findUniqueOrThrow({
		where: { id: assetId },
		include: {
			product: {
				include: {
					manufacturer: true,
					category: { include: { inspectionTypes: { select: { typeId: true } } } },
					inspectionTypes: { select: { typeId: true, required: true } },
					...CABLE_ENDS,
					ports: { include: { connector: true }, orderBy: { sortOrder: 'asc' } }
				}
			},
			location: true,
			organization: { select: ORG_SUMMARY_SELECT },
			bundle: {
				select: { id: true, imagePath: true, template: { select: { name: true, caption: true } } }
			},
			parent: PARENT_SELECT,
			accessories: ACCESSORIES_INCLUDE,
			inspectionSchedules: {
				select: { typeId: true, intervalMonths: true, overrideMonths: true, nextDue: true }
			}
		}
	});

	if (!systemAdmin && !orgIds.includes(asset.organizationId)) {
		appError(403, 'unauthorized');
	}

	assetImageForRead(asset);
	// A container in a bundle is that bundle's case — its tag is the kit's number.
	const isBundleCase =
		asset.product.isContainer && asset.bundleId !== null
			? (await bundleCaseOf(asset.bundleId))?.id === asset.id
			: false;
	return { ...assetWithCableNames(asset), isBundleCase };
});

export const getInventorySummary = query(
	v.optional(v.string()),
	async (organizationId?: string) => {
		const user = await requireAuth();
		const queryOrgIds = await scopedOrgIds(user.id, organizationId);

		const products = await prisma.product.findMany({
			include: {
				manufacturer: true,
				assets: {
					where: { organizationId: { in: queryOrgIds }, ...ACTIVE_ASSET_WHERE },
					select: { id: true, status: true }
				}
			},
			orderBy: { name: 'asc' }
		});

		return products
			.filter((p) => p.assets.length > 0)
			.map((p) => ({
				id: p.id,
				name: p.name,
				manufacturer: p.manufacturer,
				total: p.assets.length,
				available: p.assets.filter((a) => a.status === 'AVAILABLE').length,
				unavailable: p.assets.filter((a) => a.status === 'UNAVAILABLE').length,
				maintenance: p.assets.filter((a) => a.status === 'MAINTENANCE').length,
				broken: p.assets.filter((a) => a.status === 'BROKEN').length
			}));
	}
);

export const getManufacturers = query(async () => {
	await requireAuth();
	return await prisma.manufacturer.findMany({
		include: { _count: { select: { products: true } } },
		orderBy: { name: 'asc' }
	});
});

const updateManufacturerSchema = v.object({
	manufacturerId: v.string(),
	name: v.string()
});

// Rules in services/manufacturers.ts, shared with `/api/v1`.
export const updateManufacturer = command(updateManufacturerSchema, async (input) => {
	const user = await requireAuth();
	const manufacturer = await updateManufacturerRecord(user.id, input);
	await Promise.all([
		getManufacturers().refresh(),
		refreshEquipmentViews({ products: true, allOrgs: true })
	]);
	return manufacturer;
});

const mergeManufacturersSchema = v.object({
	targetManufacturerId: v.string(),
	sourceManufacturerId: v.string()
});

export const mergeManufacturers = command(mergeManufacturersSchema, async (input) => {
	const user = await requireAuth();
	const { target, source, movedProducts } = await mergeManufacturersRecord(user.id, input);
	await Promise.all([
		getManufacturers().refresh(),
		getProducts(target.id).refresh(),
		getProducts(source.id).refresh(),
		refreshEquipmentViews({ products: true, allOrgs: true, inventory: true })
	]);
	return { movedProducts };
});

export const getCategories = query(async () => {
	await requireAuth();
	return await prisma.category.findMany({
		include: { inspectionTypes: { select: { typeId: true } } },
		orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }]
	});
});

const updateCategorySchema = v.object({
	categoryId: v.string(),
	name: v.optional(v.string()),
	nameDe: v.optional(v.nullable(v.string())),
	color: v.optional(v.string()),
	sortOrder: v.optional(v.number()),
	/** Which contacts feed, on a cable in this department. See $lib/cable. */
	cableInputGender: v.optional(v.nullable(v.picklist(['male', 'female'])))
});

/**
 * Categories are global, not per-org — one org renaming "Light" would rename it
 * on every other org's assets — so editing them is a system-admin action.
 * `name` stays the English source name; `nameDe` is what the German UI and a
 * German billing document show.
 */
export const updateCategory = command(updateCategorySchema, async (input) => {
	const user = await requireAuth();
	const { category } = await updateCategoryRecord(user.id, input);
	await getCategories().refresh();
	return category;
});

export const getLocations = query(v.optional(v.string()), async (organizationId?: string) => {
	const user = await requireAuth();
	const queryOrgIds = await scopedOrgIds(user.id, organizationId);

	return await prisma.location.findMany({
		where: { organizationId: { in: queryOrgIds } },
		include: {
			address: true,
			organization: { select: { name: true, shortName: true } },
			_count: { select: { assets: { where: ACTIVE_ASSET_WHERE }, assetBundles: true } }
		},
		orderBy: { name: 'asc' }
	});
});

const addressInputSchema = v.object({
	line1: v.string(),
	line2: v.optional(v.string()),
	postalCode: v.string(),
	city: v.string()
});

const createLocationSchema = v.object({
	organizationId: v.string(),
	name: v.string(),
	address: addressInputSchema
});

export const createLocation = command(createLocationSchema, async (input) => {
	await requireOrgInventory(input.organizationId);

	const location = await prisma.$transaction(async (tx) => {
		const address = await tx.address.create({
			data: {
				line1: input.address.line1.trim(),
				line2: input.address.line2?.trim() || null,
				postalCode: input.address.postalCode.trim(),
				city: input.address.city.trim()
			}
		});

		return await tx.location.create({
			data: {
				organizationId: input.organizationId,
				name: input.name.trim(),
				addressId: address.id
			},
			include: { address: true }
		});
	});

	await getLocations(input.organizationId).refresh();
	await getLocations().refresh();
	await getPlaceableLocations().refresh();
	await getKnownAddresses().refresh();
	return location;
});

const updateLocationSchema = v.object({
	locationId: v.string(),
	name: v.optional(v.string()),
	address: v.optional(addressInputSchema)
});

export const updateLocation = command(updateLocationSchema, async (input) => {
	const location = await prisma.location.findUniqueOrThrow({
		where: { id: input.locationId },
		select: { id: true, organizationId: true, addressId: true }
	});

	await requireOrgInventory(location.organizationId);

	const updated = await prisma.$transaction(async (tx) => {
		if (input.address) {
			await tx.address.update({
				where: { id: location.addressId },
				data: {
					line1: input.address.line1.trim(),
					line2: input.address.line2?.trim() || null,
					postalCode: input.address.postalCode.trim(),
					city: input.address.city.trim()
				}
			});
		}

		return await tx.location.update({
			where: { id: input.locationId },
			data: input.name ? { name: input.name.trim() } : {},
			include: { address: true }
		});
	});

	await getLocations(location.organizationId).refresh();
	await getLocations().refresh();
	await getPlaceableLocations().refresh();
	await getKnownAddresses().refresh();
	return updated;
});

/**
 * Every location a unit can be put at: those of every org the user belongs to
 * (DEVICE_VIEWER included — a friend's garage counts), and any other holding
 * units of their orgs. `own` marks the orgs whose units the user may move,
 * which the picker lists first. See `services/locations.ts`.
 */
export const getPlaceableLocations = query(async () => {
	const user = await requireAuth();
	const [where, writable] = await Promise.all([
		placeableLocationWhere(user.id),
		writableOrgIds(user.id)
	]);
	const locations = await prisma.location.findMany({
		where,
		include: {
			address: { select: { city: true } },
			organization: { select: { id: true, name: true, shortName: true } }
		},
		orderBy: { name: 'asc' }
	});
	return locations.map((location) => ({
		...location,
		own: writable.includes(location.organizationId)
	}));
});

/** The user's starred location per org: `{ [organizationId]: locationId }`. */
export const getDefaultLocations = query(async () => {
	const user = await requireAuth();
	const rows = await prisma.userDefaultLocation.findMany({
		where: { userId: user.id },
		select: { organizationId: true, locationId: true }
	});
	return Object.fromEntries(rows.map((r) => [r.organizationId, r.locationId])) as Record<
		string,
		string
	>;
});

const setDefaultLocationSchema = v.object({
	organizationId: v.string(),
	locationId: v.nullable(v.string())
});

/**
 * Stars a location as where this user's new units of an org go, or clears the
 * star with `null`. Only the user's own default changes, so any member may set
 * it — the location only has to be one the org's units may be put at.
 */
export const setDefaultLocation = command(
	setDefaultLocationSchema,
	async ({ organizationId, locationId }) => {
		const user = await requireAuth();
		if (!(await userOrgIds(user.id)).includes(organizationId)) appError(403, 'unauthorized');
		if (locationId === null) {
			await prisma.userDefaultLocation.deleteMany({ where: { userId: user.id, organizationId } });
		} else {
			const location = await prisma.location.findUniqueOrThrow({ where: { id: locationId } });
			if (!(await canPlaceAt(user.id, location, organizationId))) appError(400, 'location_invalid');
			await prisma.userDefaultLocation.upsert({
				where: { userId_organizationId: { userId: user.id, organizationId } },
				create: { userId: user.id, organizationId, locationId },
				update: { locationId }
			});
		}
		await getDefaultLocations().refresh();
	}
);

const mergeLocationsSchema = v.object({ sourceId: v.string(), targetId: v.string() });

/**
 * Folds one location into another and deletes it: two names for one place.
 * Whatever pointed at the first points at the second — units and cases of any
 * org, the stocktake rows and scopes, so a closed report keeps its counts.
 * Deleting takes inventory rights on the org that owns the source; the target
 * may be any location the user could put a unit at, a friend's included.
 */
export const mergeLocations = command(mergeLocationsSchema, async ({ sourceId, targetId }) => {
	const user = await requireAuth();
	if (sourceId === targetId) appError(400, 'location_invalid');
	const source = await prisma.location.findUniqueOrThrow({
		where: { id: sourceId },
		select: { id: true, organizationId: true, addressId: true }
	});
	await requireOrgInventory(source.organizationId);
	const target = await prisma.location.findFirst({
		where: {
			id: targetId,
			...((await isSystemAdmin(user.id)) ? {} : await placeableLocationWhere(user.id))
		},
		select: { id: true, organizationId: true }
	});
	if (!target) appError(400, 'location_invalid');

	const affectedOrgIds = (
		await prisma.asset.findMany({
			where: { locationId: sourceId },
			select: { organizationId: true },
			distinct: ['organizationId']
		})
	).map((a) => a.organizationId);

	const moved = await prisma.$transaction(async (tx) => {
		const assets = await tx.asset.updateMany({
			where: { locationId: sourceId },
			data: { locationId: target.id }
		});
		const bundles = await tx.assetBundle.updateMany({
			where: { locationId: sourceId },
			data: { locationId: target.id }
		});
		await tx.stocktakeItem.updateMany({
			where: { expectedLocationId: sourceId },
			data: { expectedLocationId: target.id }
		});
		await tx.stocktakeItem.updateMany({
			where: { foundLocationId: sourceId },
			data: { foundLocationId: target.id }
		});
		await tx.stocktakeEvent.updateMany({
			where: { locationId: sourceId },
			data: { locationId: target.id }
		});
		// A star on the source was a star on the place, which is now the target.
		await tx.userDefaultLocation.updateMany({
			where: { locationId: sourceId },
			data: { locationId: target.id }
		});

		// One row per product and location: where the target already has one, the
		// two add up, which is what counting one place under two names amounts to.
		for (const line of await tx.stocktakeLine.findMany({ where: { locationId: sourceId } })) {
			const twin = await tx.stocktakeLine.findUnique({
				where: {
					stocktakeId_productId_locationId: {
						stocktakeId: line.stocktakeId,
						productId: line.productId,
						locationId: target.id
					}
				}
			});
			if (twin) {
				await tx.stocktakeLine.update({
					where: { id: twin.id },
					data: { expected: twin.expected + line.expected, out: twin.out + line.out }
				});
				await tx.stocktakeLine.delete({ where: { id: line.id } });
			} else {
				await tx.stocktakeLine.update({ where: { id: line.id }, data: { locationId: target.id } });
			}
		}
		for (const count of await tx.stocktakeCount.findMany({ where: { locationId: sourceId } })) {
			const twin = await tx.stocktakeCount.findFirst({
				where: {
					stocktakeId: count.stocktakeId,
					productId: count.productId,
					locationId: target.id,
					userId: count.userId
				}
			});
			if (twin) {
				await tx.stocktakeCount.update({
					where: { id: twin.id },
					data: { count: twin.count + count.count }
				});
				await tx.stocktakeCount.delete({ where: { id: count.id } });
			} else {
				await tx.stocktakeCount.update({
					where: { id: count.id },
					data: { locationId: target.id }
				});
			}
		}
		const scoped = await tx.stocktake.findMany({
			where: { scope: { path: ['locationIds'], array_contains: [sourceId] } },
			select: { id: true, scope: true }
		});
		for (const stocktake of scoped) {
			const scope = stocktake.scope as { locationIds: string[] } & Record<string, unknown>;
			const locationIds = [
				...new Set(scope.locationIds.map((id) => (id === sourceId ? target.id : id)))
			];
			await tx.stocktake.update({
				where: { id: stocktake.id },
				data: { scope: { ...scope, locationIds } }
			});
		}

		await tx.location.delete({ where: { id: sourceId } });
		// An address belongs to one owner; this one's is gone with it.
		await tx.address.deleteMany({
			where: {
				id: source.addressId,
				locations: { none: {} },
				productions: { none: {} },
				organizations: { none: {} },
				customers: { none: {} }
			}
		});
		return { assets: assets.count, bundles: bundles.count };
	});

	await Promise.all([
		getLocations(source.organizationId).refresh(),
		getLocations(target.organizationId).refresh(),
		getLocations().refresh(),
		getPlaceableLocations().refresh(),
		getDefaultLocations().refresh(),
		getKnownAddresses().refresh(),
		refreshEquipmentViews({ organizationIds: affectedOrgIds, bundles: true })
	]);
	return moved;
});

/**
 * Every product, or one maker's. `null` asks for the products with no maker at
 * all, which the wizard lists under "No manufacturer" like any other.
 */
export const getProducts = query(
	v.optional(v.nullable(v.string())),
	async (manufacturerId?: string | null) => {
		await requireAuth();
		const products = await prisma.product.findMany({
			where: manufacturerId === undefined ? undefined : { manufacturerId },
			orderBy: { name: 'asc' },
			include: { manufacturer: true, category: true, ...CABLE_ENDS }
		});
		return products.map((p) => withCableNames(p));
	}
);

/**
 * The vocabulary the cable forms offer: what this pool already calls its
 * cables, merged with a starter list so day one isn't a blank field.
 * Deliberately not a lookup table — `Product.cableType` is free text, and the
 * next cable is always one nobody anticipated. What the catalogue holds wins on
 * spelling, because that is the spelling the rest of the inventory is filed
 * under.
 *
 * `byType` is the prefill: picking "Schuko" fills the connectors and the
 * category from the newest Schuko product, which is a better guess than any
 * list we could maintain — it is what this pool actually owns.
 */
export const getCableVocabulary = query(async () => {
	await requireAuth();
	const rows = await prisma.product.findMany({
		where: {
			OR: [
				{ cableType: { not: null } },
				{ connectorAId: { not: null } },
				{ connectorBId: { not: null } },
				{ lengthCm: { not: null } }
			]
		},
		select: {
			cableType: true,
			categoryId: true,
			connectorARef: { select: { name: true } },
			connectorBRef: { select: { name: true } }
		},
		orderBy: { createdAt: 'desc' }
	});

	// Case-insensitive dedup, first spelling seen wins. Catalogue values go in
	// first, so a pool that writes "schuko" keeps writing it.
	const merge = (fromCatalog: string[], starters: readonly string[]) => {
		const seen = new Map<string, string>();
		for (const value of [...fromCatalog, ...starters]) {
			const name = value.trim();
			if (!name) continue;
			const key = name.toLowerCase();
			if (!seen.has(key)) seen.set(key, name);
		}
		return [...seen.values()];
	};

	const byType: Record<
		string,
		{ connectorA: string | null; connectorB: string | null; categoryId: string | null }
	> = {};
	for (const row of rows) {
		const type = row.cableType?.trim();
		// Newest first, so the first row of a type is the precedent.
		if (!type || byType[type]) continue;
		byType[type] = {
			connectorA: row.connectorARef?.name ?? null,
			connectorB: row.connectorBRef?.name ?? null,
			categoryId: row.categoryId
		};
	}
	for (const [type, ends] of Object.entries(CABLE_TYPE_DEFAULTS)) {
		if (!byType[type]) byType[type] = { ...ends, categoryId: null };
	}

	return {
		// Whether the pool holds any cables decides whether the device list shows
		// cable filters — a pool of lamps shouldn't grow a row of controls that
		// can only ever match nothing.
		hasCables: rows.length > 0,
		types: merge(
			rows.flatMap((r) => (r.cableType ? [r.cableType] : [])),
			CABLE_TYPE_SUGGESTIONS
		),
		// Connectors are not here: they are rows of their own now, with pictures,
		// and `getConnectors` serves them. Types have no such table — there is
		// nothing to hang on a cable type but its name.
		byType
	};
});

/**
 * The complete product catalogue. Counts remain scoped to the selected
 * organization(s), but products with no matching units must stay visible: this
 * is also the place where abandoned catalogue rows are cleaned up.
 */
export const getProductCatalog = query(v.optional(v.string()), async (organizationId?: string) => {
	const user = await requireAuth();
	return catalogRows(user.id, organizationId);
});

/**
 * One product as the catalogue lists it, for its own page. The page used to
 * await the whole catalogue to pick one row out of it — 482 products with their
 * prices, ports and counts before anything was on screen. Null once it is gone
 * (merged away, deleted), which the page answers itself.
 */
export const getCatalogProduct = query(v.string(), async (productId: string) => {
	const user = await requireAuth();
	const [row] = await catalogRows(user.id, undefined, { id: productId });
	return row ?? null;
});

/**
 * Active units per product across the user's orgs — the counts the catalogue
 * carries, without the catalogue. The product page's merge dialog says how many
 * units the other product brings along.
 */
export const getProductUnitCounts = query(async () => {
	const user = await requireAuth();
	const queryOrgIds = await scopedOrgIds(user.id, undefined);
	const rows = await prisma.asset.groupBy({
		by: ['productId'],
		where: { organizationId: { in: queryOrgIds }, ...ACTIVE_ASSET_WHERE },
		_count: { _all: true }
	});
	return Object.fromEntries(rows.map((r) => [r.productId, r._count._all])) as Record<
		string,
		number
	>;
});

/** The catalogue's rows — all of them, or the products `where` picks. */
async function catalogRows(
	userId: string,
	organizationId: string | undefined,
	where: Prisma.ProductWhereInput = {}
) {
	const queryOrgIds = await scopedOrgIds(userId, organizationId);
	const priceOrgIds = await priceVisibleOrgIds(userId, queryOrgIds);
	const productIds = where.id ? { productId: where.id as string } : {};

	const assetScope = { organizationId: { in: queryOrgIds }, ...ACTIVE_ASSET_WHERE };

	const products = await prisma.product.findMany({
		where,
		include: {
			manufacturer: true,
			category: { include: { inspectionTypes: { select: { typeId: true } } } },
			inspectionTypes: { select: { typeId: true, required: true } },
			// One row per org that owns units — `owningOrgIds` is what lets the
			// wizard grey out identity fields the server would refuse to change.
			assets: { select: { organizationId: true }, distinct: ['organizationId'] },
			// Prices are per-org and only the user's own orgs' are anyone's business —
			// and of those, only the ones they read more than the equipment of.
			orgPrices: {
				where: { organizationId: { in: priceOrgIds } },
				select: { organizationId: true, netPurchasePrice: true }
			},
			_count: { select: { assets: { where: assetScope } } },
			// A loom's ways, and the device's panel. Carried here because the
			// product editor is built on this row, on /products and on a product's
			// own page alike.
			...CABLE_ENDS,
			ports: { include: { connector: true }, orderBy: { sortOrder: 'asc' } },
			dmxModes: { orderBy: { sortOrder: 'asc' } }
		},
		orderBy: [{ manufacturer: { name: 'asc' } }, { name: 'asc' }]
	});

	// Units that hang off a parent. A product whose every unit does is only ever
	// an accessory — nobody rents it on its own, so the "missing price" filter
	// leaves it out unless asked. Its own query: `_count` can't count one
	// relation twice with two different filters.
	const accessoryCounts = await prisma.asset.groupBy({
		by: ['productId'],
		where: { ...assetScope, ...productIds, parentAssetId: { not: null } },
		_count: { _all: true }
	});
	const accessoryCountOf = new Map(accessoryCounts.map((r) => [r.productId, r._count._all]));

	// The units `assetCount` leaves out but a delete still has to answer to:
	// retired ones in scope, and any unit of an org outside it. Without these
	// the editor showed "0 units" beside a Delete it refused.
	const [retiredCounts, elsewhereCounts] = await Promise.all([
		prisma.asset.groupBy({
			by: ['productId'],
			where: {
				organizationId: { in: queryOrgIds },
				...productIds,
				...RETIRED_ASSET_WHERE
			},
			_count: { _all: true }
		}),
		prisma.asset.groupBy({
			by: ['productId'],
			where: { organizationId: { notIn: queryOrgIds }, ...productIds },
			_count: { _all: true }
		})
	]);
	const retiredCountOf = new Map(retiredCounts.map((r) => [r.productId, r._count._all]));
	const elsewhereCountOf = new Map(elsewhereCounts.map((r) => [r.productId, r._count._all]));

	return products.map(({ _count, assets, orgPrices, ...product }) => ({
		...withCableNames(product),
		assetCount: _count.assets,
		accessoryCount: accessoryCountOf.get(product.id) ?? 0,
		retiredCount: retiredCountOf.get(product.id) ?? 0,
		elsewhereCount: elsewhereCountOf.get(product.id) ?? 0,
		hasAssets: assets.length > 0,
		owningOrgIds: assets.map((a) => a.organizationId),
		prices: orgPrices
	}));
}

/** One way of a loom as a form sends it. */
const cableWaySchema = v.object({
	count: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(99)),
	cableType: v.optional(v.nullable(v.string())),
	connectorA: v.optional(v.nullable(v.string())),
	connectorB: v.optional(v.nullable(v.string()))
});

const cableAttrsSchema = v.object({
	/** The wire, not the ends: CAT7, 2,5 mm². Optional — most cables have nothing
	 * to say here that the connectors do not already say. */
	cableType: v.optional(v.nullable(v.string())),
	connectorA: v.optional(v.nullable(v.string())),
	connectorB: v.optional(v.nullable(v.string())),
	lengthCm: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1)))),
	/**
	 * A loom's ways, where the cable carries more than one pair of ends. Empty on
	 * an ordinary lead, whose single pair is `connectorA`/`connectorB` above — a
	 * cable is one or the other, never both.
	 */
	ways: v.optional(v.array(cableWaySchema))
});

/**
 * "The same cable" as a Prisma filter. The three text columns are free text, so
 * they are compared without case — "schuko m" typed by hand is the "Schuko M"
 * the picker wrote, and the forms' duplicate warning (`cableTwinKey`) already
 * reads them that way. The ends are matched by their connector's slug, which is
 * that same comparison. A null stays a plain `null`, which Prisma reads as IS
 * NULL: a blank end only ever matches a blank end.
 */
function sameCableWhere(cable: CableInput): Prisma.ProductWhereInput {
	const text = (value: string | null) =>
		value === null ? null : { equals: value, mode: 'insensitive' as const };
	const end = (name: string | null) => (name ? { is: { slug: connectorSlug(name) } } : null);
	return {
		cableType: text(cable.cableType),
		connectorARef: end(cable.connectorA),
		connectorBRef: end(cable.connectorB),
		lengthCm: cable.lengthCm
	};
}

/**
 * The catalogue row this cable already is, if it is one. An ordinary lead is a
 * filter; a loom is not, because "the same multiset of ways" is not something a
 * `where` can ask — `every`/`some` cannot count. So its ways are compared here,
 * over the few candidates that already match the columns.
 *
 * Which branch runs matters in both directions: an ordinary lead must not match
 * a loom that happens to share its length, so it asks for a product with no
 * ways at all.
 */
async function findSameCable(
	manufacturerId: string | null,
	cable: CableInput,
	ways: readonly CableWayAttrs[]
): Promise<{ id: string } | null> {
	if (ways.length === 0) {
		return await prisma.product.findFirst({
			where: { manufacturerId, ...sameCableWhere(cable), ways: { none: {} } },
			select: { id: true }
		});
	}
	const candidates = await prisma.product.findMany({
		where: { manufacturerId, ...sameCableWhere(cable), ways: { some: {} } },
		select: { id: true, ways: CABLE_WAYS }
	});
	const key = waysKey(ways);
	return candidates.find((p) => waysKey(p.ways.map((w) => withEndNames(w))) === key) ?? null;
}

/** The manufacturer/product half of a create form, which two commands now ask for. */
const productRefSchema = {
	productId: v.optional(v.string()),
	newProductName: v.optional(v.string()),
	newProductImagePath: v.optional(v.string()),
	newProductNetPurchasePrice: v.optional(v.nullable(v.pipe(v.number(), v.minValue(0)))),
	newProductCable: v.optional(v.nullable(cableAttrsSchema)),
	newProductIsLicense: v.optional(v.boolean()),
	categoryId: v.optional(v.string()),
	manufacturerId: v.optional(v.string()),
	newManufacturerName: v.optional(v.string()),
	newManufacturerLogoPath: v.optional(v.string())
};

type ProductRef = {
	[K in keyof typeof productRefSchema]?: v.InferOutput<(typeof productRefSchema)[K]>;
};

/**
 * Turns "this product" or "a product nobody has named yet" into a product id,
 * creating the manufacturer and the product on the way if that is what was
 * asked for. Both create-shaped commands take the same eight fields, and the
 * order they are resolved in matters — a new product needs its manufacturer to
 * exist first.
 */
async function resolveProductRef(
	data: ProductRef,
	organizationId: string,
	userId: string
): Promise<string> {
	// No manufacturer is an answer, not a gap: a product nobody makes in
	// particular — a Schuko lead, a generic laptop — is filed without one.
	let manufacturerId = data.manufacturerId ?? null;
	if (data.newManufacturerName && !manufacturerId) {
		// "New" as typed, but a maker of that name in another spelling is the
		// same maker — the scanner's product form and this one must not end up
		// with "Neutrik" and "neutrik" side by side.
		const name = data.newManufacturerName.trim();
		const m =
			(await prisma.manufacturer.findFirst({
				where: { name: { equals: name, mode: 'insensitive' } }
			})) ??
			(await prisma.manufacturer.create({
				data: { name, logoPath: data.newManufacturerLogoPath?.trim() || null }
			}));
		manufacturerId = m.id;
		await getManufacturers().refresh();
		// The product lists come with the caller's `refreshEquipmentViews({ products: true })`.
	}

	const cable = data.newProductCable ? normalizeCable(data.newProductCable) : null;
	const ways = normalizeWays(data.newProductCable?.ways);
	const newCable = cable && isCable({ ...cable, ways }) ? cable : null;

	let productId = data.productId;
	if (data.newProductName && !productId && newCable) {
		// The same lead described twice is one product, as in `createCableBatch`:
		// a second "Schuko 10 m" is a row the device list can never merge back.
		// Nulls stay null, so a blank end only matches a blank end.
		const existing = await findSameCable(manufacturerId, newCable, ways);
		if (existing) {
			productId = existing.id;
			// A price typed for the "new" product still counts, but only where this
			// org hasn't priced the existing one — it must not overwrite a tariff.
			if (data.newProductNetPurchasePrice != null) {
				const priced = await prisma.orgProductPrice.findFirst({
					where: { organizationId, productId: existing.id },
					select: { productId: true }
				});
				if (!priced) {
					await prisma.orgProductPrice.create({
						data: {
							organizationId,
							productId: existing.id,
							netPurchasePrice: data.newProductNetPurchasePrice
						}
					});
				}
			}
		}
	}

	if (data.newProductName && !productId) {
		if (!data.categoryId) appError(400, 'category_required');
		// The rules every new product answers to — shared with `POST /api/v1/products`.
		const { product: p, connectorsCreated } = await createProductRecord(userId, {
			name: data.newProductName,
			manufacturerId,
			categoryId: data.categoryId,
			imagePath: data.newProductImagePath,
			isLicense: data.newProductIsLicense,
			cable,
			ways
		});
		// The price given alongside a brand-new product is the creating org's own
		// — prices are per-org, so it binds nobody else.
		if (data.newProductNetPurchasePrice != null) {
			await prisma.orgProductPrice.create({
				data: {
					organizationId,
					productId: p.id,
					netPurchasePrice: data.newProductNetPurchasePrice
				}
			});
		}
		productId = p.id;
		await getProducts(manufacturerId).refresh();
		if (connectorsCreated.length > 0) await getConnectors().refresh();
		if (data.newProductCable) {
			await getCableVocabulary().refresh();
			await getConnectorUsage().refresh();
		}
	}

	if (!productId) appError(400, 'product_required');
	return productId;
}

/**
 * What a listing shows once an org has gained units of some products — as far
 * as the calling page holds it (`.updates(...EQUIPMENT_VIEWS)`, see
 * `refreshEquipmentViews`). The device list, the inventory counts and the
 * catalogue are the heaviest queries there are, and refreshing them all sent
 * each one back with every batch of new cables.
 */
async function refreshAfterUnitsCreated(
	organizationId: string,
	productIds: string[],
	change: Omit<EquipmentChange, 'organizationIds' | 'inventory' | 'productIds'> = {}
) {
	await refreshEquipmentViews({
		organizationIds: [organizationId],
		inventory: true,
		productIds: [...new Set(productIds)],
		...change
	});
	// An open form shows the next number in its blank tag fields.
	await getNextAssetTag(organizationId).refresh();
}

const createAssetsSchema = v.object({
	organizationId: v.string(),
	locationId: v.string(),
	// Set when the units being created land somewhere immediately — attached to
	// a parent ("New accessory" on the asset detail page) or inside a kit ("New
	// device" on the bundle page). They are created already there rather than
	// created and then moved, so a failure can't leave a loose unit behind that
	// nobody asked for. Mutually exclusive: an accessory's kit is its parent's.
	parentAssetId: v.optional(v.string()),
	bundleId: v.optional(v.string()),
	...productRefSchema,
	/**
	 * Give each new unit the accessories the org's other units of this product
	 * already carry — see `productAccessoryProfile`. Asked for at the point of
	 * creation because that is the only moment anyone knows the answer: a
	 * fixture registered without its brackets is not obviously missing them.
	 */
	copyProductAccessories: v.optional(v.boolean()),
	/**
	 * Take those accessories out of the pool's loose stock where it has any,
	 * instead of registering a new one per unit. Only meaningful alongside
	 * `copyProductAccessories`, and off by default — see `reuseAccessoryStock`.
	 */
	reuseExistingAccessories: v.optional(v.boolean()),
	items: v.array(
		v.object({
			serialNumber: v.optional(v.string()),
			assetTag: v.optional(v.string()),
			noAssetTag: v.optional(v.boolean())
		})
	)
});

export const createAssets = command(createAssetsSchema, async (data) => {
	const user = await requireAuth();
	await requireOrgInventory(data.organizationId, 'asset_create_forbidden');

	const productId = await resolveProductRef(data, data.organizationId, user.id);

	// An accessory is wherever its parent is and in whatever kit its parent is
	// in, so the parent decides both — the caller's locationId is ignored. The
	// parent-side guards are the ones from `attachAccessory`; the child-side ones
	// can't fail for a unit that is being created here and now.
	if (data.parentAssetId && data.bundleId) {
		appError(400, 'accessory_bundle_conflict');
	}

	const parent = data.parentAssetId
		? await prisma.asset.findUniqueOrThrow({
				where: { id: data.parentAssetId },
				select: {
					id: true,
					status: true,
					organizationId: true,
					locationId: true,
					bundleId: true,
					parentAssetId: true,
					assetTag: true,
					productId: true,
					product: { select: { name: true, manufacturer: { select: { name: true } } } }
				}
			})
		: null;
	if (parent) {
		if (parent.organizationId !== data.organizationId) {
			appError(409, 'accessory_org_mismatch');
		}
		if (isRetiredStatus(parent.status)) {
			appError(409, 'asset_retired_no_accessories');
		}
		if (parent.parentAssetId) {
			appError(409, 'accessory_nested');
		}
	}

	// A kit's own location wins over the caller's for the same reason a parent's
	// does — `addAssetToBundle` applies it to anything joining an existing
	// bundle. The kit's checks are shared with `/api/v1/assets` (`kitForNewUnits`).
	const bundle = data.bundleId
		? await kitForNewUnits({
				bundleId: data.bundleId,
				organizationId: data.organizationId,
				productIds: data.items.map(() => productId)
			})
		: null;

	const locationId = parent?.locationId ?? bundle?.locationId ?? data.locationId;
	const location = await prisma.location.findUniqueOrThrow({ where: { id: locationId } });
	if (!(await canPlaceAt(user.id, location, data.organizationId)))
		appError(400, 'location_invalid');

	// What the org's other units of this product already carry. Read before the
	// transaction opens, so it describes the fleet as it was — the units being
	// created here are not in it. An accessory gets none of its own: one level
	// deep, and a power cable has no brackets.
	const accessoryProfile =
		data.copyProductAccessories && !data.parentAssetId
			? await productAccessoryProfile(productId, data.organizationId)
			: null;

	const { created: assets, reusedAccessoryIds } = await prisma.$transaction((tx) =>
		createUnitsInTx(tx, {
			userId: user.id,
			organizationId: data.organizationId,
			locationId: location.id,
			units: data.items.map((item) => ({ ...item, productId })),
			parent,
			bundleId: bundle?.id ?? null,
			accessoryProfile,
			reuseAccessoryStock: data.reuseExistingAccessories
		})
	);

	await refreshAfterUnitsCreated(data.organizationId, [productId], {
		bundles: !!(parent?.bundleId ?? bundle?.id),
		// A product named in the form is created on the way — see `resolveProductRef`.
		products: true,
		// A unit taken off the shelf has its own page, and it has just changed
		// parent, kit and possibly shelf on it. The new units nobody holds yet.
		assetIds: reusedAccessoryIds
	});
	// If these were accessories, the parent's product now carries one more of them.
	if (parent) {
		await getAsset(parent.id).refresh();
		await getAssetHistory(parent.id).refresh();
		await getProductAccessoryProfile({
			productId: parent.productId,
			organizationId: data.organizationId
		}).refresh();
	}
	const touchedBundleId = parent?.bundleId ?? bundle?.id ?? null;
	if (touchedBundleId) {
		if (bundle) await getBundleTypeSpec(bundle.templateId).refresh();
		await getBundle(touchedBundleId).refresh();
	}

	// The new units as the form shows them, read once after the transaction:
	// creating them in bulk returns none of their relations.
	const rows = await prisma.asset.findMany({
		where: { id: { in: assets.map((a) => a.id) } },
		include: { product: LIST_PRODUCT, location: LIST_LOCATION }
	});
	const byId = new Map(rows.map((row) => [row.id, row]));
	return assets.map((a) => withProductCableNames(byId.get(a.id)!));
});

// ── Cables, by the box ───────────────────────────────────────────────────────
// Cables are the most numerous and least individual thing in the pool: nobody
// registers one, they register ten. `createAssets` asks for a manufacturer, a
// product, a serial number and a tag per unit, which is four questions too many
// for "10× Schuko 10 m" — so this command takes rows of
// (type, ends, length, quantity) and does the product lookup itself.

const cableBatchRowSchema = v.object({
	...cableAttrsSchema.entries,
	/** null means no manufacturer — a Schuko lead has no brand worth filing. */
	manufacturerId: v.nullable(v.string()),
	categoryId: v.string(),
	name: v.pipe(v.string(), v.trim(), v.minLength(1)),
	quantity: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(200))
});

const createCableBatchSchema = v.object({
	organizationId: v.string(),
	locationId: v.string(),
	/** Number the cables — honoured only where the org numbers its units at all. */
	assignAssetTags: v.optional(v.boolean()),
	/** A case to put them straight into — a drawer of cables is often a case's. */
	bundleId: v.optional(v.string()),
	/**
	 * Or a new one of this name, made with them: a new bundle type and its one
	 * case, filed under the first row's category (editable on the bundle page).
	 */
	newBundleName: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1))),
	rows: v.pipe(v.array(cableBatchRowSchema), v.minLength(1))
});

export const createCableBatch = command(createCableBatchSchema, async (data) => {
	const user = await requireAuth();
	await requireOrgInventory(data.organizationId, 'asset_create_forbidden');

	// Same rules as registering one unit into a kit (`createAssets`): the kit is
	// this org's, its own location wins, and what goes in answers to its type.
	const bundle = data.bundleId
		? await prisma.assetBundle.findUniqueOrThrow({
				where: { id: data.bundleId },
				select: {
					id: true,
					locationId: true,
					templateId: true,
					template: { select: { organizationId: true } }
				}
			})
		: null;
	if (bundle && bundle.template.organizationId !== data.organizationId) {
		appError(409, 'bundle_org_mismatch');
	}
	const location = await prisma.location.findUniqueOrThrow({
		where: { id: bundle?.locationId ?? data.locationId }
	});
	if (!(await canPlaceAt(user.id, location, data.organizationId)))
		appError(400, 'location_invalid');
	const { autoAssetTags: numbered } = await prisma.organization.findUniqueOrThrow({
		where: { id: data.organizationId },
		select: { autoAssetTags: true }
	});

	const seenCategories = new Set<string>();
	for (const row of data.rows) {
		if (seenCategories.has(row.categoryId)) continue;
		await prisma.category.findUniqueOrThrow({ where: { id: row.categoryId } });
		seenCategories.add(row.categoryId);
	}

	// Products are resolved before the transaction opens, the way
	// `resolveProductRef` does it — a catalogue row is not this org's to roll
	// back, and two rows describing the same cable have to end up sharing one.
	const productByKey = new Map<string, { productId: string; created: boolean }>();
	const resolved: { productId: string; name: string; productCreated: boolean; quantity: number }[] =
		[];

	// Resolved up front so every row compares and stores the catalogue's
	// spelling: "schuko m" typed on one row and "Schuko M" picked on another are
	// the same cable, and share one product.
	const connectors = await ensureConnectors(
		data.rows.flatMap((row) => [row.connectorA, row.connectorB])
	);

	for (const row of data.rows) {
		const typed = normalizeCable(row);
		const cable = {
			...typed,
			connectorA: connectors.name(typed.connectorA),
			connectorB: connectors.name(typed.connectorB)
		};
		const manufacturerId = row.manufacturerId;

		// The batch grid is for ordinary leads: one pair of ends per row. A loom is
		// made up in the product form, where its ways have somewhere to go.
		if (!isCable({ ...cable, ways: [] })) {
			appError(400, 'cable_row_incomplete', [row.name]);
		}

		const key = [
			manufacturerId ?? '',
			cable.cableType?.toLowerCase() ?? '',
			cable.connectorA?.toLowerCase() ?? '',
			cable.connectorB?.toLowerCase() ?? '',
			cable.lengthCm ?? ''
		].join('|');

		let entry = productByKey.get(key);
		if (!entry) {
			// Nulls are passed as `null`, never left undefined: to Prisma
			// `undefined` means "don't filter on this", so a blank connector would
			// match any cable and a second product would be created every time.
			const existing = await findSameCable(manufacturerId, cable, []);
			if (existing) {
				entry = { productId: existing.id, created: false };
			} else {
				// The same ends were not found, so a product of this name is a
				// different cable — and would be a second entry nobody could tell apart.
				await assertProductNameFree(row.name, manufacturerId ?? null);
				const product = await prisma.product.create({
					data: {
						name: row.name.trim(),
						manufacturerId,
						categoryId: row.categoryId,
						...connectors.ends(cable),
						createdById: user.id
					},
					select: { id: true }
				});
				entry = { productId: product.id, created: true };
			}
			productByKey.set(key, entry);
		}

		resolved.push({
			productId: entry.productId,
			name: row.name.trim(),
			productCreated: entry.created,
			quantity: row.quantity
		});
	}

	// Checked once the products are known, before a single unit exists. A
	// product created just now is in no type yet, so a type already on the
	// shelf refuses it — the same as registering it into the kit one by one.
	if (bundle) {
		await assertAdditionsFitType({
			templateId: bundle.templateId,
			bundleId: bundle.id,
			productIds: resolved.flatMap((row) => Array(row.quantity).fill(row.productId))
		});
	}

	const units = resolved.flatMap((row) =>
		Array.from({ length: row.quantity }, () => ({
			productId: row.productId,
			// Cables are untagged by default: a sticker on a 1.5 m Schuko lead
			// costs more to maintain than the unit is worth. The form remembers
			// the choice for pools that do tag them.
			noAssetTag: !(data.assignAssetTags && numbered)
		}))
	);

	// A new case is made in the same transaction as its cables, so a batch that
	// fails leaves no empty bundle behind.
	const newBundleName = bundle ? undefined : data.newBundleName;
	const { created, made } = await prisma.$transaction(async (tx) => {
		const made = newBundleName
			? await tx.assetBundle.create({
					data: {
						template: {
							create: {
								name: newBundleName,
								organizationId: data.organizationId,
								categoryId: data.rows[0].categoryId
							}
						}
					},
					select: { id: true, templateId: true }
				})
			: null;
		const { created } = await createUnitsInTx(tx, {
			userId: user.id,
			organizationId: data.organizationId,
			locationId: location.id,
			units,
			bundleId: bundle?.id ?? made?.id ?? null
		});
		return { created, made };
	});
	if (made) await getBundleTypeSpec(made.templateId).refresh();
	if (bundle) {
		await getBundleTypeSpec(bundle.templateId).refresh();
		await getBundle(bundle.id).refresh();
	}
	await refreshAfterUnitsCreated(
		data.organizationId,
		resolved.map((r) => r.productId),
		{ bundles: !!(bundle ?? made), products: true, cables: true }
	);
	if (connectors.created.length > 0) await getConnectors().refresh();

	return {
		created: created.length,
		rows: resolved,
		/** The case they went into — the new one, if one was made. */
		bundleId: bundle?.id ?? made?.id ?? null
	};
});

// Enough of a production to name it to someone who may not be allowed to —
// see `visibleProductionName`.
const PRODUCTION_NAME_SELECT = {
	id: true,
	name: true,
	organizationId: true,
	organization: { select: { name: true, shortName: true } }
} as const;

export const getAssetHistory = query(v.string(), async (assetId: string) => {
	const user = await requireAuth();
	const orgIds = await userOrgIds(user.id);
	const systemAdmin = await isSystemAdmin(user.id);

	const asset = await prisma.asset.findUniqueOrThrow({
		where: { id: assetId },
		select: { organizationId: true }
	});
	if (!systemAdmin && !orgIds.includes(asset.organizationId)) {
		appError(403, 'unauthorized');
	}

	const canSee = await productionVisibility(user.id);
	const history = await prisma.assetTransaction.findMany({
		where: { assetId },
		include: {
			user: { select: { name: true, email: true } },
			production: { select: PRODUCTION_NAME_SELECT }
		},
		orderBy: { createdAt: 'desc' }
	});

	// A unit lent to another org's production did go there, so the entry stays —
	// named after the org, and flagged so the page doesn't link to a production
	// that would only refuse to open. The name lives in the entry's JSON as well
	// as on the relation, and both have to go.
	return history.map(({ production, ...tx }) => {
		if (!production || canSee(production)) {
			return { ...tx, productionRestricted: false };
		}
		const name = visibleProductionName(production, canSee);
		const data =
			tx.data && typeof tx.data === 'object' && !Array.isArray(tx.data)
				? {
						...tx.data,
						...('productionName' in tx.data ? { productionName: name } : {}),
						...('fromProductionName' in tx.data ? { fromProductionName: name } : {})
					}
				: tx.data;
		return { ...tx, data, productionRestricted: true };
	});
});

const updateAssetSchema = v.object({
	assetId: v.string(),
	serialNumber: v.optional(v.string()),
	assetTag: v.optional(v.string()),
	status: v.optional(v.picklist(ASSET_STATUSES)),
	locationId: v.optional(v.string()),
	purchaseDate: v.optional(v.nullable(v.string()))
});

export const updateAsset = command(updateAssetSchema, async (input) => {
	const user = await requireAuth();

	const asset = await prisma.asset.findUniqueOrThrow({
		where: { id: input.assetId },
		include: {
			location: true,
			product: { include: { manufacturer: true } },
			bundle: { include: { template: true } },
			accessories: { select: { id: true } }
		}
	});

	await requireOrgInventory(asset.organizationId);

	// A sold or decommissioned unit is a historical record. Its status stays
	// editable so a mis-click can be undone; everything else is frozen.
	const nextStatus = input.status;
	const editedFields = Object.keys(input).filter((k) => k !== 'assetId' && k !== 'status');
	if (isRetiredStatus(asset.status) && editedFields.length > 0) {
		appError(409, 'asset_retired_status_only');
	}

	const retiring = !!nextStatus && isRetiredStatus(nextStatus) && !isRetiredStatus(asset.status);
	if (retiring) {
		const openItem = await prisma.productionItem.findFirst({
			where: { assetId: asset.id, status: { in: ['PENDING', 'APPROVED', 'CHECKED_OUT'] } },
			include: { production: { select: PRODUCTION_NAME_SELECT } }
		});
		if (openItem) {
			const canSee = await productionVisibility(user.id);
			appError(409, 'asset_still_booked', [visibleProductionName(openItem.production, canSee)]);
		}
	}

	let nextLocation: { id: string; name: string } | undefined = undefined;
	if ('locationId' in input) {
		if (input.locationId) {
			const loc = await prisma.location.findUniqueOrThrow({ where: { id: input.locationId } });
			if (!(await canPlaceAt(user.id, loc, asset.organizationId)))
				appError(400, 'location_invalid');
			nextLocation = loc;
		} else {
			appError(400, 'location_required');
		}
	}

	const updateData: {
		serialNumber?: string | null;
		assetTag?: string | null;
		status?: string;
		locationId?: string;
		bundleId?: string | null;
		parentAssetId?: string | null;
		purchaseDate?: Date | null;
	} = {};

	const changes: FieldChange[] = [];
	if ('purchaseDate' in input) {
		updateData.purchaseDate = input.purchaseDate ? new Date(input.purchaseDate) : null;
	}
	if ('serialNumber' in input) {
		const serialNumber = input.serialNumber?.trim() || null;
		updateData.serialNumber = serialNumber;
		if (serialNumber !== asset.serialNumber)
			changes.push({ field: 'serialNumber', from: asset.serialNumber, to: serialNumber });
	}
	if ('assetTag' in input) {
		const assetTag = input.assetTag?.trim() || null;
		if (assetTag && assetTag !== asset.assetTag) {
			// The column is unique, but a constraint violation would surface as a
			// bare 500. Say which unit has the tag instead — the one typing it is
			// the one who can tell whether it was a typo or a duplicate sticker.
			const holder = await prisma.asset.findUnique({
				where: { assetTag },
				select: { product: { select: { name: true } }, serialNumber: true }
			});
			if (holder) {
				const label = holder.serialNumber
					? `${holder.product.name} (S/N ${holder.serialNumber})`
					: holder.product.name;
				appError(409, 'asset_tag_in_use', [assetTag, label]);
			}
			const kit = await kitHoldingTag([assetTag]);
			if (kit) appError(409, 'asset_tag_in_use', [assetTag, kit.name]);
		}
		updateData.assetTag = assetTag;
		if (assetTag !== asset.assetTag)
			changes.push({ field: 'assetTag', from: asset.assetTag, to: assetTag });
	}
	if (nextStatus) {
		updateData.status = nextStatus;
		if (nextStatus !== asset.status)
			changes.push({ field: 'status', from: asset.status, to: nextStatus });
	}
	// A unit that has left the pool has left its kit with it. Un-retiring won't
	// put it back — it has to be added to a bundle again like any other asset.
	if (retiring && asset.bundleId) {
		updateData.bundleId = null;
		changes.push({ field: 'bundle', from: asset.bundle?.template.name ?? null, to: null });
	}
	// The same for what it was attached to, in both directions: a retired cable
	// stops being this converter's cable, and a retired converter stops holding
	// live cables that are still in service.
	const detachingAccessories = retiring ? asset.accessories.map((a) => a.id) : [];
	if (retiring && asset.parentAssetId) {
		updateData.parentAssetId = null;
		changes.push({ field: 'accessoryOf', from: asset.parentAssetId, to: null });
	}
	if (nextLocation !== undefined) {
		updateData.locationId = nextLocation.id;
		if (nextLocation.id !== asset.locationId)
			changes.push({
				field: 'location',
				from: asset.location?.name ?? null,
				to: nextLocation.name,
				fromRef: asset.locationId ? { type: 'location', id: asset.locationId } : null,
				toRef: { type: 'location', id: nextLocation.id }
			});
	}

	const updated = await prisma.$transaction(async (tx) => {
		const result = await tx.asset.update({
			where: { id: input.assetId },
			data: updateData,
			include: {
				product: { include: { manufacturer: true } },
				location: true,
				organization: { select: ORG_SUMMARY_SELECT },
				bundle: { select: { id: true, template: { select: { name: true, caption: true } } } }
			}
		});
		if (detachingAccessories.length > 0) {
			await releaseAccessoriesOf(tx, user.id, [{ id: asset.id, label: assetLabel(asset) }]);
		} else if (updateData.locationId) {
			// Whatever is attached to this unit is physically wherever it is.
			await syncAccessories(tx, asset.id, { locationId: updateData.locationId });
		}
		return result;
	});

	if (changes.length > 0) {
		await prisma.assetTransaction.create({
			data: {
				assetId: asset.id,
				userId: user.id,
				action: 'UPDATED',
				data: { type: 'UPDATED', changes }
			}
		});
	}

	await getAsset(input.assetId).refresh();
	await getAssetHistory(input.assetId).refresh();
	if (asset.parentAssetId) await getAsset(asset.parentAssetId).refresh();
	await refreshEquipmentViews({
		organizationIds: [asset.organizationId],
		assetIds: asset.accessories.map((a) => a.id),
		inventory: true,
		bundles: !!(retiring && asset.bundleId)
	});
	await getLocations(asset.organizationId).refresh();
	if (retiring && asset.bundleId) await getBundle(asset.bundleId).refresh();

	return updated;
});

/**
 * A retired unit stops holding its accessories: they are detached, and leave
 * the kit they were only in through it. Left in the kit, a cable would hang off
 * nothing and still be booked with the kit, without anyone having put it there.
 */
async function releaseAccessoriesOf(
	tx: AssetTx,
	userId: string,
	parents: { id: string; label: string }[]
) {
	if (parents.length === 0) return;
	const labels = new Map(parents.map((p) => [p.id, p.label]));
	const orphans = await tx.asset.findMany({
		where: { parentAssetId: { in: [...labels.keys()] } },
		select: { id: true, parentAssetId: true, bundleId: true }
	});
	if (orphans.length === 0) return;
	await tx.asset.updateMany({
		where: { id: { in: orphans.map((o) => o.id) } },
		data: { parentAssetId: null, bundleId: null }
	});
	await tx.assetTransaction.createMany({
		data: orphans.map((o) => {
			const data: AccessoryDetachedData = {
				type: 'ACCESSORY_DETACHED',
				parentAssetId: o.parentAssetId!,
				parentLabel: labels.get(o.parentAssetId!) ?? ''
			};
			return { assetId: o.id, userId, action: data.type, data };
		})
	});
	const byKit = new Map<string, string[]>();
	for (const o of orphans) {
		if (!o.bundleId) continue;
		byKit.set(o.bundleId, [...(byKit.get(o.bundleId) ?? []), o.id]);
	}
	// Not `withParent`: the parent stayed behind, retired, and this one went.
	for (const [kitId, assetIds] of byKit) {
		await logKitMoves(tx, userId, 'left', { id: kitId }, { assetIds });
	}
}

const bulkUpdateAssetStatusSchema = v.object({
	assetIds: v.array(v.string()),
	status: v.picklist(ASSET_STATUSES)
});

/**
 * Set one status across a hand-picked selection — the Devices list's bulk
 * action, and the only way to un-retire a batch.
 *
 * It applies the same guards `updateAsset` applies to a single unit, but as an
 * all-or-nothing batch: a booked asset aborts the whole call rather than
 * leaving half a selection retired, because the fix (unbook it, try again) is
 * easier to act on than working out which rows went through. Assets already at
 * the target status are simply not written, so a selection that spans statuses
 * doesn't fill the history with no-op entries.
 */
export const bulkUpdateAssetStatus = command(bulkUpdateAssetStatusSchema, async (input) => {
	const user = await requireAuth();
	const systemAdmin = await isSystemAdmin(user.id);

	const assets = await prisma.asset.findMany({
		where: { id: { in: input.assetIds } },
		select: {
			id: true,
			status: true,
			organizationId: true,
			bundleId: true,
			parentAssetId: true,
			assetTag: true,
			product: { select: { name: true, manufacturer: { select: { name: true } } } },
			bundle: { select: { template: { select: { name: true } } } }
		}
	});
	if (assets.length === 0) appError(404, 'assets_not_found');

	const organizationIds = [...new Set(assets.map((a) => a.organizationId))];

	if (!systemAdmin) {
		const memberships = await prisma.orgMembership.findMany({
			where: {
				userId: user.id,
				organizationId: { in: organizationIds },
				role: { in: ['ADMIN', 'OWNER'] }
			},
			select: { organizationId: true }
		});
		const allowed = new Set(memberships.map((m) => m.organizationId));
		if (organizationIds.some((id) => !allowed.has(id))) appError(403, 'unauthorized');
	}

	const changing = assets.filter((a) => a.status !== input.status);
	const retiring = isRetiredStatus(input.status)
		? changing.filter((a) => !isRetiredStatus(a.status))
		: [];

	if (retiring.length > 0) {
		const openItems = await prisma.productionItem.findMany({
			where: {
				assetId: { in: retiring.map((a) => a.id) },
				status: { in: ['PENDING', 'APPROVED', 'CHECKED_OUT'] }
			},
			include: { production: { select: PRODUCTION_NAME_SELECT } }
		});
		if (openItems.length > 0) {
			const canSee = await productionVisibility(user.id);
			const blocked = new Set(openItems.map((i) => i.assetId)).size;
			const names = [...new Set(openItems.map((i) => visibleProductionName(i.production, canSee)))];
			const shown = names
				.slice(0, 3)
				.map((n) => `"${n}"`)
				.join(', ');
			const list = names.length > 3 ? `${shown}, …` : shown;
			if (blocked === 1) appError(409, 'assets_still_booked_one', [list]);
			appError(409, 'assets_still_booked_many', [blocked, list]);
		}
	}

	// A unit that has left the pool has left its kit with it. Un-retiring won't
	// put it back — it has to be added to a bundle again like any other asset.
	const unbundling = retiring.filter((a) => a.bundleId);
	// The same for accessories, in both directions — see `updateAsset`.
	const detaching = retiring.filter((a) => a.parentAssetId);
	const orphaning = retiring;

	if (changing.length > 0) {
		await prisma.$transaction(async (tx) => {
			await tx.asset.updateMany({
				where: { id: { in: changing.map((a) => a.id) } },
				data: { status: input.status }
			});
			if (unbundling.length > 0) {
				await tx.asset.updateMany({
					where: { id: { in: unbundling.map((a) => a.id) } },
					data: { bundleId: null }
				});
			}
			if (detaching.length > 0) {
				await tx.asset.updateMany({
					where: { id: { in: detaching.map((a) => a.id) } },
					data: { parentAssetId: null }
				});
			}
			await releaseAccessoriesOf(
				tx,
				user.id,
				orphaning.map((a) => ({ id: a.id, label: assetLabel(a) }))
			);
			const unbundledIds = new Set(unbundling.map((a) => a.id));
			const detachedIds = new Set(detaching.map((a) => a.id));
			await tx.assetTransaction.createMany({
				data: changing.map((asset) => {
					const changes: FieldChange[] = [
						{ field: 'status', from: asset.status, to: input.status }
					];
					if (unbundledIds.has(asset.id)) {
						changes.push({
							field: 'bundle',
							from: asset.bundle?.template.name ?? null,
							to: null
						});
					}
					if (detachedIds.has(asset.id)) {
						changes.push({
							field: 'accessoryOf',
							from: asset.parentAssetId,
							to: null
						});
					}
					return {
						assetId: asset.id,
						userId: user.id,
						action: 'UPDATED',
						data: { type: 'UPDATED', changes }
					};
				})
			});
		});
	}

	const bundleIds = [...new Set(unbundling.map((a) => a.bundleId as string))];

	// A unit page and its history only where the page holds them: a bulk change
	// of forty units used to send forty of each back.
	await refreshEquipmentViews({
		assetIds: changing.map((a) => a.id),
		organizationIds,
		bundleIds,
		inventory: true,
		bundles: bundleIds.length > 0
	});

	return {
		updated: changing.length,
		unchanged: assets.length - changing.length,
		status: input.status
	};
});

// Deleting an asset is only ever right for one that was never actually used: a
// mis-scan, or a row created to try something out. Used means it left the
// house — it went out on a job, it was inspected, or it is named on an offer or
// an invoice — and each of those is a record outside this asset that exists
// precisely so it can't be quietly rewritten. The honest way out of a real unit
// is retiring it — see RETIRED_ASSET_STATUSES.
//
// Every check below is the reason this isn't left to the database. Prisma
// cascades ProductionItem, AssetTransaction and Inspection, so the delete would
// succeed and take the history with it. OfferItem and InvoiceItem are worse:
// they reference an asset by id with no foreign key at all, so nothing but this
// would stop a delete from orphaning a line on an issued invoice.

// Like every other failure here, the guards below go through `appError`: a plain
// Error from a remote function never reaches the browser — SvelteKit replaces it
// with "Internal Error" — and here the message *is* the feature, naming which kind
// of history is in the way and pointing at decommissioning instead.

/**
 * Actions an asset accumulates without ever leaving the shelf. Being edited,
 * moved between locations, or bolted onto a unit and taken off again are all
 * internal bookkeeping: the only record of them is this asset's own history,
 * which goes when the asset does, so none of them leaves anything pointing at a
 * row that isn't there. A bracket that spent a week on a fixture and came off
 * again is still a bracket nobody ever used.
 *
 * Deliberately a positive list rather than a list of the actions that block:
 * a future action nobody has thought about here should stop a delete, not wave
 * it through.
 */
const UNUSED_ASSET_ACTIONS = [
	'CREATED',
	'UPDATED',
	'LOCATION_ASSIGNED',
	'ACCESSORY_ATTACHED',
	'ACCESSORY_DETACHED',
	// Putting a unit in a case and taking it out again is setting it up too.
	'BUNDLE_JOINED',
	'BUNDLE_LEFT',
	// Storing a licence key is setting the unit up, not using it. Revealing one
	// is use, and deliberately not in this list: deleting the unit would take
	// the record of who saw the key with it.
	'CREDENTIALS_SET',
	'CREDENTIALS_REMOVED'
];

export const deleteAsset = command(v.string(), async (assetId: string) => {
	const asset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId } });

	const user = await requireOrgInventory(asset.organizationId);

	const booked = await prisma.productionItem.findFirst({
		where: { assetId },
		include: { production: { select: PRODUCTION_NAME_SELECT } }
	});
	if (booked) {
		const canSee = await productionVisibility(user.id);
		appError(409, 'asset_delete_booked', [visibleProductionName(booked.production, canSee)]);
	}

	const moved = await prisma.assetTransaction.findFirst({
		where: { assetId, action: { notIn: UNUSED_ASSET_ACTIONS } }
	});
	if (moved) {
		appError(409, 'asset_delete_history');
	}

	const inspected = await prisma.inspection.findFirst({ where: { assetId } });
	if (inspected) {
		appError(409, 'asset_delete_inspected');
	}

	// The FK is ON DELETE SET NULL, so this would succeed and quietly leave the
	// cables loose. Detaching is a deliberate act, and the person deleting a
	// parent should be the one to decide where its accessories go.
	const attached = await prisma.asset.findFirst({ where: { parentAssetId: assetId } });
	if (attached) {
		appError(409, 'asset_delete_has_accessories');
	}

	const [offerLine, invoiceLine] = await Promise.all([
		prisma.offerItem.findFirst({ where: { assetId } }),
		prisma.invoiceItem.findFirst({ where: { assetId } })
	]);
	if (offerLine || invoiceLine) {
		appError(409, 'asset_delete_billed');
	}

	const { organizationId, bundleId, parentAssetId } = asset;
	await prisma.asset.delete({ where: { id: assetId } });

	if (parentAssetId) await getAsset(parentAssetId).refresh();
	await refreshEquipmentViews({
		organizationIds: [organizationId],
		inventory: true,
		bundles: !!bundleId
	});
	await getLocations(organizationId).refresh();
	if (bundleId) await getBundle(bundleId).refresh();
});

const updateProductSchema = v.object({
	productId: v.string(),
	name: v.optional(v.string()),
	/** `undefined` leaves the maker alone; `null` says the product has none. */
	manufacturerId: v.optional(v.nullable(v.string())),
	categoryId: v.optional(v.string()),
	imagePath: v.optional(v.string()),
	/**
	 * `undefined` leaves the cable columns alone; `null` says this is not a cable
	 * any more and clears all four, the loom's ways included. Anything else
	 * replaces them wholesale — a cable's attributes describe one physical thing
	 * and are edited together.
	 */
	cable: v.optional(v.nullable(cableAttrsSchema)),
	/** Whether units of this product are licences carrying credentials. */
	isLicense: v.optional(v.boolean()),
	/** Its units are never swapped for one another — see services/unit-swap.ts. */
	notInterchangeable: v.optional(v.boolean()),
	/** Its units are pack cases — see "Pack cases" in CLAUDE.md. */
	isContainer: v.optional(v.boolean()),
	/** What the team calls it, and the longer notes. `''` clears either. */
	caption: v.optional(v.string()),
	details: v.optional(v.string())
});

export const updateProduct = command(updateProductSchema, async (input) => {
	const user = await requireAuth();
	const result = await updateProductRecord(user.id, input);
	if (result.imageChanged) redrawPreviewsOf(result.product.id);
	await refreshProductViews({
		cable: result.cableChanged,
		connectorsCreated: result.connectorsCreated
	});
	return result.product;
});

const setProductPortsSchema = v.object({
	productId: v.string(),
	ports: v.pipe(
		v.array(
			v.object({
				connectorId: v.pipe(v.string(), v.minLength(1)),
				count: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(999)),
				label: v.nullable(v.pipe(v.string(), v.maxLength(80))),
				requirement: v.optional(v.nullable(v.picklist(PORT_REQUIREMENTS)), null),
				signal: v.optional(v.nullable(v.picklist(PORT_SIGNALS)), null),
				namePattern: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(80))), null)
			})
		),
		v.maxLength(100)
	)
});

/**
 * The connectors built into a device, replaced as one list.
 *
 * Follows the picture rule rather than the identity rule, because a panel is
 * the same kind of thing: a description someone looked up, not what decides
 * which product a unit is. So the first panel is open to anyone who works in
 * an org at all, and changing one somebody already entered answers to
 * `productControl` like a replaced picture does.
 */
export const setProductPorts = command(setProductPortsSchema, async (input) => {
	const user = await requireAuth();
	const { changed } = await setProductPortsRecord(user.id, input.productId, input.ports);
	if (!changed) return;
	await refreshProductViews({
		cable: false,
		connectorsCreated: false
	});
	await getConnectorUsage().refresh();
});

const setProductDmxModesSchema = v.object({
	productId: v.string(),
	modes: v.pipe(
		v.array(
			v.object({
				name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60)),
				channels: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(512))
			})
		),
		v.maxLength(50)
	)
});

/**
 * A fixture's DMX modes, replaced as one list. Same rule as the panel — see
 * `setProductDmxModes` in the service.
 */
export const setProductDmxModes = command(setProductDmxModesSchema, async (input) => {
	const user = await requireAuth();
	const { changed } = await setProductDmxModesRecord(user.id, input.productId, input.modes);
	if (!changed) return;
	await refreshProductViews({ cable: false, connectorsCreated: false });
});

/**
 * Everything that shows a product's name, picture or cable attributes — as far
 * as the page that changed it holds it. Shared by `updateProduct`,
 * `setProductPorts` and `revertCatalogChange`.
 *
 * Every device list and every unit shows its product, and refreshing all of
 * them sent each one back in the response: 3.7 MB for one saved photo on an
 * install of 700 units, over a line that moves 350 KB/s. So the caller names
 * what it holds — `.updates(...PRODUCT_VIEWS)`, see `#lib/product-views.js` — and
 * only that is refreshed. Naming the query functions rather than instances
 * covers every instance the client has cached, including one a page left
 * behind that has not been collected yet; one nobody holds is fetched afresh
 * when a page opens it.
 */
async function refreshProductViews(changed: { cable: boolean; connectorsCreated: boolean }) {
	// The limit is far above what one client caches: a request over it puts the
	// query into an error state instead of refreshing it.
	await Promise.all([
		requested(getProducts, 100).refreshAll(),
		requested(getProductCatalog, 100).refreshAll(),
		requested(getCatalogProduct, 100).refreshAll(),
		requested(getProductUnitCounts, 100).refreshAll(),
		requested(getAssets, 100).refreshAll(),
		requested(getAsset, 100).refreshAll(),
		requested(getInventorySummary, 100).refreshAll()
	]);
	if (changed.connectorsCreated) await getConnectors().refresh();
	if (changed.cable) {
		await getCableVocabulary().refresh();
		await getConnectorUsage().refresh();
	}
}

/** Delete a catalogue row only when no unit, including a retired one, refers to it. */
export const deleteProduct = command(v.string(), async (productId: string) => {
	const user = await requireAuth();
	const product = await deleteProductRecord(user.id, productId);
	await refreshEquipmentViews({ products: true, cables: true });

	return { id: product.id };
});

const duplicateProductSchema = v.object({
	productId: v.string(),
	name: v.pipe(v.string(), v.trim(), v.minLength(1))
});

/**
 * A new catalogue row that starts as a copy of another: for the variant of a
 * device or the next length of a lead, where everything but one detail is
 * already typed in. Adding a product is open to anyone who works in an org,
 * and so is this — the copy is theirs, created by them.
 *
 * Prices are not copied: they are each org's own, and a variant is exactly the
 * thing whose price differs.
 */
export const duplicateProduct = command(duplicateProductSchema, async (input) => {
	const user = await requireAuth();
	if (!(await isSystemAdmin(user.id)) && (await writableOrgIds(user.id)).length === 0) {
		appError(403, 'product_edit_forbidden');
	}

	const source = await prisma.product.findUniqueOrThrow({
		where: { id: input.productId },
		include: {
			ways: { orderBy: { sortOrder: 'asc' } },
			ports: { orderBy: { sortOrder: 'asc' } }
		}
	});

	// The editor says so while typing; this is the backstop.
	await assertProductNameFree(input.name, source.manufacturerId);

	const copy = await prisma.product.create({
		data: {
			name: input.name,
			manufacturerId: source.manufacturerId,
			categoryId: source.categoryId,
			// Stored objects are never deleted, so two rows can share one picture.
			imagePath: source.imagePath,
			cableType: source.cableType,
			connectorAId: source.connectorAId,
			connectorBId: source.connectorBId,
			lengthCm: source.lengthCm,
			isLicense: source.isLicense,
			createdById: user.id,
			ways: {
				create: source.ways.map((w) => ({
					count: w.count,
					connectorAId: w.connectorAId,
					connectorBId: w.connectorBId,
					cableType: w.cableType,
					sortOrder: w.sortOrder
				}))
			},
			ports: {
				create: source.ports.map((port) => ({
					connectorId: port.connectorId,
					count: port.count,
					label: port.label,
					requirement: port.requirement,
					sortOrder: port.sortOrder
				}))
			}
		},
		select: { id: true }
	});

	await refreshEquipmentViews({ products: true, cables: true });

	return { id: copy.id };
});

// ── Merging duplicate products ───────────────────────────────────────────────
// The rules are `mergeProducts` in services/products.ts; this refreshes what
// the moved units show up in.

const mergeProductsSchema = v.object({
	targetProductId: v.string(),
	sourceProductId: v.string()
});

export const mergeProducts = command(mergeProductsSchema, async (input) => {
	const user = await requireAuth();
	const { target, source, moving, ...inherited } = await mergeProductsRecord(user.id, input);
	const { targetProductId, sourceProductId } = input;

	const orgIds = [...new Set(moving.map((a) => a.organizationId))];
	// Both products' accessory profiles are derived from what units carry, so
	// they move whichever side the units were on. The parents' too: a unit
	// whose accessory just became a different product is a unit whose fleet no
	// longer carries what it carried.
	const profiles = new Map<string, { productId: string; organizationId: string }>();
	for (const organizationId of orgIds) {
		for (const productId of [targetProductId, sourceProductId]) {
			profiles.set(`${productId}:${organizationId}`, { productId, organizationId });
		}
	}
	for (const asset of moving) {
		if (!asset.parent) continue;
		const key = `${asset.parent.productId}:${asset.organizationId}`;
		profiles.set(key, {
			productId: asset.parent.productId,
			organizationId: asset.organizationId
		});
	}

	const bundleIds = [...new Set(moving.flatMap((a) => a.bundleId ?? []))];
	await getProducts(target.manufacturerId).refresh();
	await getProducts(source.manufacturerId).refresh();
	await refreshEquipmentViews({
		organizationIds: orgIds,
		assetIds: moving.map((a) => a.id),
		bundleIds,
		productIds: [...new Set([...profiles.values()].map((key) => key.productId))],
		products: true,
		cables: true,
		inventory: true,
		bundles: bundleIds.length > 0
	});

	return { movedAssets: moving.length, ...inherited };
});

// ── Per-org product pricing ──────────────────────────────────────────────────
// See OrgProductPrice in the schema: the catalog is shared, the price is not.

export const getOrgProductPrices = query(v.string(), async (organizationId: string) => {
	const user = await requireAuth();
	await scopedOrgIds(user.id, organizationId);
	// A DEVICE_VIEWER belongs to the org and sees its equipment, but a price is
	// the business. Null rather than an empty list, so the page leaves the price
	// out instead of saying none is set.
	if (!(await readsOrgRecords(user.id, organizationId))) return null;
	return prisma.orgProductPrice.findMany({
		where: { organizationId },
		select: { productId: true, netPurchasePrice: true }
	});
});

const setOrgProductPriceSchema = v.object({
	organizationId: v.string(),
	productId: v.string(),
	/** Null clears the org's price for this product. */
	netPurchasePrice: v.nullable(v.pipe(v.number(), v.minValue(0)))
});

export const setOrgProductPrice = command(
	setOrgProductPriceSchema,
	async ({ organizationId, productId, netPurchasePrice }) => {
		const user = await requireAuth();
		await requireOrgInventory(organizationId, 'rates_forbidden');
		await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { id: true } });

		const previous = await prisma.orgProductPrice.findUnique({
			where: { organizationId_productId: { organizationId, productId } },
			select: { netPurchasePrice: true }
		});
		if (netPurchasePrice === null) {
			await prisma.orgProductPrice.deleteMany({ where: { organizationId, productId } });
		} else {
			await prisma.orgProductPrice.upsert({
				where: { organizationId_productId: { organizationId, productId } },
				create: { organizationId, productId, netPurchasePrice },
				update: { netPurchasePrice }
			});
		}

		const from = previous ? Number(previous.netPurchasePrice) : null;
		if (from !== netPurchasePrice) {
			await logCatalogChange({
				userId: user.id,
				action: 'PRODUCT_PRICE_SET',
				productId,
				organizationId,
				data: { changes: [{ field: 'netPurchasePrice', from, to: netPurchasePrice }] }
			});
		}

		await Promise.all([
			getOrgProductPrices(organizationId).refresh(),
			refreshEquipmentViews({ products: true }),
			getOrgEquipmentValue(organizationId).refresh()
		]);
	}
);

const priceReferencesSchema = v.object({
	organizationId: v.string(),
	productIds: v.array(v.string())
});

/**
 * What others put on a product, as a starting point for this org's own price:
 * the spread across the user's other orgs (any role — the price list of an org
 * one belongs to is not a secret from its members here), and the exact price
 * of every org that lent this org units of the product. A borrower is shown
 * the lender's price because it is what the device is worth to its owner, and
 * reselling a loan below that is the mistake this exists to prevent.
 */
export const getPriceReferences = query(
	priceReferencesSchema,
	async ({ organizationId, productIds }) => {
		const user = await requireAuth();
		await scopedOrgIds(user.id, organizationId);
		if (productIds.length === 0) return {};

		const peerOrgIds = (await userOrgIds(user.id)).filter((id) => id !== organizationId);
		const lentItems = await prisma.productionItem.findMany({
			where: {
				production: { organizationId },
				status: { notIn: ['DECLINED', 'CANCELLED', 'WITHDRAWN', 'DRAFT'] },
				asset: { productId: { in: productIds }, organizationId: { not: organizationId } }
			},
			select: { asset: { select: { productId: true, organizationId: true } } }
		});
		const lenderIdsByProduct = new Map<string, Set<string>>();
		for (const { asset } of lentItems) {
			const ids = lenderIdsByProduct.get(asset.productId) ?? new Set<string>();
			ids.add(asset.organizationId);
			lenderIdsByProduct.set(asset.productId, ids);
		}
		const lenderIds = [...new Set(lentItems.map((item) => item.asset.organizationId))];

		const prices = await prisma.orgProductPrice.findMany({
			where: {
				productId: { in: productIds },
				organizationId: { in: [...new Set([...peerOrgIds, ...lenderIds])] }
			},
			select: {
				productId: true,
				organizationId: true,
				netPurchasePrice: true,
				organization: { select: { name: true } }
			}
		});

		const result: Record<
			string,
			{
				peers: { count: number; min: number; median: number; max: number } | null;
				lenders: { organizationId: string; name: string; price: number }[];
			}
		> = {};
		for (const productId of productIds) {
			const rows = prices.filter((p) => p.productId === productId);
			const lenderSet = lenderIdsByProduct.get(productId);
			// A lender is listed with its exact price below; counting it into the
			// spread as well would show the same org twice.
			const peerPrices = rows
				.filter((p) => peerOrgIds.includes(p.organizationId) && !lenderSet?.has(p.organizationId))
				.map((p) => Number(p.netPurchasePrice))
				.sort((a, b) => a - b);
			const mid = Math.floor(peerPrices.length / 2);
			result[productId] = {
				peers:
					peerPrices.length === 0
						? null
						: {
								count: peerPrices.length,
								min: peerPrices[0],
								max: peerPrices[peerPrices.length - 1],
								median:
									peerPrices.length % 2
										? peerPrices[mid]
										: Math.round(((peerPrices[mid - 1] + peerPrices[mid]) / 2) * 100) / 100
							},
				lenders: rows
					.filter((p) => lenderSet?.has(p.organizationId))
					.map((p) => ({
						organizationId: p.organizationId,
						name: p.organization.name,
						price: Number(p.netPurchasePrice)
					}))
					.sort((a, b) => naturalCompare(a.name, b.name))
			};
		}
		return result;
	}
);

// The catalog audit trail, newest first — system-admin only, because it spans
// every org's activity.
export const getCatalogTransactions = query(async () => {
	await requireSystemAdmin();
	const entries = await prisma.catalogTransaction.findMany({
		orderBy: { createdAt: 'desc' },
		take: 200,
		include: { user: { select: { name: true, email: true } } }
	});
	// The log's references are soft — resolve what still exists so the page can
	// show names instead of ids, and fall back to the id for merged-away rows.
	const [products, manufacturers, categories, organizations] = await Promise.all([
		prisma.product.findMany({
			where: {
				id: { in: [...new Set(entries.map((e) => e.productId).filter((id): id is string => !!id))] }
			},
			select: { id: true, name: true, imagePath: true, manufacturer: { select: { name: true } } }
		}),
		prisma.manufacturer.findMany({
			where: {
				id: {
					in: [...new Set(entries.map((e) => e.manufacturerId).filter((id): id is string => !!id))]
				}
			},
			select: { id: true, name: true }
		}),
		prisma.category.findMany({
			where: {
				id: {
					in: [...new Set(entries.map((e) => e.categoryId).filter((id): id is string => !!id))]
				}
			},
			select: { id: true, name: true, nameDe: true }
		}),
		prisma.organization.findMany({
			where: {
				id: {
					in: [...new Set(entries.map((e) => e.organizationId).filter((id): id is string => !!id))]
				}
			},
			select: { id: true, name: true, shortName: true }
		})
	]);
	return {
		entries,
		products: Object.fromEntries(products.map((p) => [p.id, productLabel(p)] as const)),
		productImages: Object.fromEntries(products.map((p) => [p.id, p.imagePath] as const)),
		manufacturers: Object.fromEntries(manufacturers.map((m) => [m.id, m.name] as const)),
		categories: Object.fromEntries(categories.map((c) => [c.id, c.nameDe || c.name] as const)),
		organizations: Object.fromEntries(
			organizations.map((o) => [o.id, o.shortName || o.name] as const)
		)
	};
});

/** Put a product back the way one log entry found it — see `revertCatalogChange` in services/products.ts. */
export const revertCatalogChange = command(v.string(), async (entryId: string) => {
	const user = await requireSystemAdmin();
	const result = await revertCatalogChangeRecord(user.id, entryId);
	await refreshProductViews({
		cable: result.cableChanged,
		connectorsCreated: result.connectorsCreated
	});
	if (result.portsReverted) await getConnectorUsage().refresh();
	await getCatalogTransactions().refresh();
});

// ── Bundle templates ─────────────────────────────────────────────────────────

export const getBundleTemplates = query(v.optional(v.string()), async (organizationId?: string) => {
	const user = await requireAuth();
	const queryOrgIds = await scopedOrgIds(user.id, organizationId);

	const templates = await prisma.bundleTemplate.findMany({
		where: { organizationId: { in: queryOrgIds } },
		include: {
			organization: { select: ORG_SUMMARY_SELECT },
			category: true,
			featuredProducts: FEATURED_PRODUCTS_SELECT,
			instances: {
				include: {
					location: LIST_LOCATION,
					// The kit it sits in, which the overview names in place of a shelf.
					parentBundle: {
						select: { id: true, tag: true, template: { select: { name: true, caption: true } } }
					},
					assets: {
						include: {
							product: LIST_PRODUCT,
							location: LIST_LOCATION,
							...CHECKED_OUT_TO_INCLUDE
						},
						orderBy: ASSET_ORDER_BY
					}
				},
				// Two instances of one bundle type are told apart by their tag and
				// nothing else, so that is the order they are listed in.
				orderBy: [{ tag: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }]
			}
		},
		orderBy: { name: 'asc' }
	});
	for (const template of templates) {
		for (const bundle of template.instances) {
			// The instances are nested under their template here rather than
			// carrying one, so the marked products are handed over explicitly.
			bundleImageForRead({ ...bundle, template });
		}
	}
	const priceOrgIds = await priceVisibleOrgIds(user.id, queryOrgIds);
	const withCheckedOutTo = checkedOutTo(await productionVisibility(user.id));
	return shareRepeated(
		templates.map((template) => ({
			...template,
			instances: template.instances.map((bundle) => ({
				...maskBundlePrice(bundle, template.organizationId, priceOrgIds),
				assets: bundle.assets.map((asset) => withCheckedOutTo(withProductCableNames(asset)))
			}))
		}))
	);
});

/**
 * What a bundle type holds — one line per product, with how many of it.
 *
 * Read off the cases that exist rather than stored, so it is always the kit as
 * it actually is. Both pickers use it to offer only what still fits, and the
 * bundle page to say what a case is short of.
 */
export const getBundleTypeSpec = query(v.string(), async (templateId: string) => {
	const user = await requireAuth();
	const template = await prisma.bundleTemplate.findUniqueOrThrow({
		where: { id: templateId },
		select: { organizationId: true }
	});
	const orgIds = await userOrgIds(user.id);
	if (!orgIds.includes(template.organizationId) && !(await isSystemAdmin(user.id))) {
		appError(403, 'unauthorized');
	}
	return bundleTypeSpec(templateId);
});

// ── Bundles (instances) ──────────────────────────────────────────────────────

export const getBundles = query(v.optional(v.string()), async (organizationId?: string) => {
	const user = await requireAuth();
	const queryOrgIds = await scopedOrgIds(user.id, organizationId);

	const bundles = await prisma.assetBundle.findMany({
		where: { template: { organizationId: { in: queryOrgIds } } },
		include: {
			template: {
				include: {
					organization: { select: ORG_SUMMARY_SELECT },
					category: true,
					featuredProducts: FEATURED_PRODUCTS_SELECT
				}
			},
			location: LIST_LOCATION,
			assets: {
				include: {
					product: LIST_PRODUCT,
					location: LIST_LOCATION,
					...CHECKED_OUT_TO_INCLUDE
				},
				orderBy: ASSET_ORDER_BY
			}
		},
		orderBy: [{ template: { name: 'asc' } }, { tag: { sort: 'asc', nulls: 'last' } }]
	});
	for (const bundle of bundles) bundleImageForRead(bundle);
	const priceOrgIds = await priceVisibleOrgIds(user.id, queryOrgIds);
	const withCheckedOutTo = checkedOutTo(await productionVisibility(user.id));
	return shareRepeated(
		bundles.map((bundle) => ({
			...maskBundlePrice(bundle, bundle.template.organizationId, priceOrgIds),
			assets: bundle.assets.map((asset) => withCheckedOutTo(withProductCableNames(asset)))
		}))
	);
});

export const getBundle = query(v.string(), async (id: string) => {
	const user = await requireAuth();
	const bundle = await prisma.assetBundle.findUniqueOrThrow({
		where: { id },
		include: {
			template: {
				include: {
					organization: { select: ORG_SUMMARY_SELECT },
					category: true,
					featuredProducts: FEATURED_PRODUCTS_SELECT
				}
			},
			location: LIST_LOCATION,
			assets: {
				include: {
					product: LIST_PRODUCT,
					organization: { select: ORG_SUMMARY_SELECT },
					location: LIST_LOCATION,
					...CHECKED_OUT_TO_INCLUDE
				},
				orderBy: ASSET_ORDER_BY
			},
			// One level of nesting: the kit it sits in, and the kits inside it.
			parentBundle: {
				select: { id: true, tag: true, template: { select: { name: true, caption: true } } }
			},
			childBundles: {
				select: {
					id: true,
					tag: true,
					imagePath: true,
					templateId: true,
					template: { select: { name: true, caption: true } },
					assets: {
						where: { parentAssetId: null },
						select: { id: true, product: { select: { name: true } } }
					}
				},
				orderBy: [{ template: { name: 'asc' } }, { tag: { sort: 'asc', nulls: 'last' } }]
			}
		}
	});

	const orgIds = await userOrgIds(user.id);
	if (!orgIds.includes(bundle.template.organizationId) && !(await isSystemAdmin(user.id))) {
		appError(403, 'unauthorized');
	}

	bundleImageForRead(bundle);
	// The page says "Not set" for a bundle without a price, so it has to be told
	// apart from one whose price this user may not see.
	const pricesVisible = await readsOrgRecords(user.id, bundle.template.organizationId);
	const withCheckedOutTo = checkedOutTo(await productionVisibility(user.id));
	// Its case: the container unit in it, whose tag is the kit's number when it
	// has none of its own (#lib/bundle-case.ts).
	const cases = bundle.assets
		.filter((a) => !isRetiredStatus(a.status))
		.map((a) => ({
			id: a.id,
			assetTag: a.assetTag,
			orgIndex: a.orgIndex,
			isContainer: a.product.isContainer
		}));
	const caseUnit = bundleCaseUnit(cases);
	return {
		...(pricesVisible ? bundle : { ...bundle, netPurchasePrice: null }),
		assets: bundle.assets.map((asset) => withCheckedOutTo(withProductCableNames(asset))),
		pricesVisible,
		caseUnitId: caseUnit?.id ?? null,
		number: bundleNumber(bundle, caseUnit),
		extraCases: extraCases(cases)
	};
});

export const regenerateBundleImage = command(v.string(), async (bundleId) => {
	const bundle = await prisma.assetBundle.findUniqueOrThrow({
		where: { id: bundleId },
		include: {
			template: { include: { category: true, featuredProducts: FEATURED_PRODUCTS_SELECT } },
			assets: { include: { product: true } }
		}
	});
	await requireOrgWrite(bundle.template.organizationId);

	const imagePath = await ensureBundleImage(bundle, true);
	await Promise.all([
		getBundle(bundleId).refresh(),
		refreshEquipmentViews({
			organizationIds: [bundle.template.organizationId],
			bundles: true
		})
	]);
	return { imagePath };
});

const createBundleInstanceSchema = v.object({
	organizationId: v.string(),
	templateId: v.optional(v.string()),
	newTemplateName: v.optional(v.string()),
	caption: v.optional(v.string()),
	details: v.optional(v.string()),
	categoryId: v.optional(v.string()),
	tag: v.optional(v.string()),
	// The units that go in, picked before the case exists. They are part of the
	// same call because a case of an existing type is only allowed to exist once
	// it holds the kit — created first and filled afterwards, it would spend the
	// time in between as a case that is not the kit, and a failure halfway
	// through would leave it that way for good.
	assetIds: v.optional(v.array(v.string())),
	// Kits that go inside the new case, as a type with an inner kit demands.
	bundleIds: v.optional(v.array(v.string())),
	// As on `addAssetsToBundle`: the picker showed that some of them sit in
	// another kit, and they move out of it.
	moveFromOtherBundles: v.optional(v.boolean())
});

export const createBundleInstance = command(createBundleInstanceSchema, async (data) => {
	const user = await requireAuth();
	const { bundle, templateId, left } = await createBundle(user.id, data);
	for (const from of left) {
		await getBundle(from.id).refresh();
		await getBundleTypeSpec(from.templateId).refresh();
	}
	await getBundleTypeSpec(templateId).refresh();
	await refreshEquipmentViews({
		organizationIds: [data.organizationId],
		assetIds: data.assetIds ?? [],
		bundles: true
	});
	return bundle;
});

const updateBundleTemplateSchema = v.object({
	templateId: v.string(),
	name: v.optional(v.string()),
	caption: v.optional(v.string()),
	details: v.optional(v.string()),
	categoryId: v.optional(v.string())
});

export const updateBundleTemplate = command(updateBundleTemplateSchema, async (input) => {
	const template = await prisma.bundleTemplate.findUniqueOrThrow({
		where: { id: input.templateId }
	});
	await requireOrgInventory(template.organizationId);

	const data: {
		name?: string;
		caption?: string | null;
		details?: string | null;
		categoryId?: string;
	} = {};
	if (input.name !== undefined) data.name = input.name.trim();
	if ('caption' in input) data.caption = input.caption?.trim() || null;
	if ('details' in input) data.details = input.details?.trim() || null;
	if (input.categoryId !== undefined) data.categoryId = input.categoryId;

	const updated = await prisma.bundleTemplate.update({
		where: { id: input.templateId },
		data,
		include: { organization: { select: ORG_SUMMARY_SELECT }, category: true }
	});

	await refreshEquipmentViews({ organizationIds: [template.organizationId], bundles: true });
	return updated;
});

const setBundleFeaturedProductsSchema = v.object({
	templateId: v.string(),
	productIds: v.array(v.string())
});

/**
 * Which products this bundle type is built around — the distro in a power kit,
 * the hazer in a haze kit.
 *
 * It sits on the template, so it holds for every case built to that spec, and
 * the only thing that reads it is the generated preview: the marked products are
 * drawn large and everything else shares the strip underneath. Marking nothing
 * leaves the old rule in place (loose units large, accessories small), which is
 * why this is a plain set and not a flag per member.
 */
export const setBundleFeaturedProducts = command(
	setBundleFeaturedProductsSchema,
	async ({ templateId, productIds }) => {
		const template = await prisma.bundleTemplate.findUniqueOrThrow({
			where: { id: templateId },
			include: { instances: { select: { id: true } } }
		});
		await requireOrgInventory(template.organizationId);

		// A product nothing in the kit is an instance of would mark a device that
		// never appears in the picture — always a mistake, never a preference.
		const wanted = [...new Set(productIds)];
		if (wanted.length > 0) {
			const held = await prisma.asset.groupBy({
				by: ['productId'],
				where: { bundle: { templateId }, productId: { in: wanted } }
			});
			const heldIds = new Set(held.map((row) => row.productId));
			if (wanted.some((id) => !heldIds.has(id))) appError(400, 'bundle_featured_not_member');
		}

		await prisma.bundleTemplate.update({
			where: { id: templateId },
			data: { featuredProducts: { set: wanted.map((id) => ({ id })) } }
		});

		// Redraw now rather than on the next read: the person who just moved the
		// mark is looking at the picture it changes.
		const instances = await prisma.assetBundle.findMany({
			where: { templateId },
			include: {
				template: { select: { featuredProducts: FEATURED_PRODUCTS_SELECT } },
				assets: { include: { product: true } }
			}
		});
		await Promise.all(instances.map((bundle) => ensureBundleImageWithoutBreakingRead(bundle)));

		await Promise.all([
			...instances.map((bundle) => getBundle(bundle.id).refresh()),
			refreshEquipmentViews({ organizationIds: [template.organizationId], bundles: true })
		]);
		return { featuredProductIds: wanted };
	}
);

const updateBundleSchema = v.object({
	bundleId: v.string(),
	tag: v.optional(v.nullable(v.string())),
	locationId: v.optional(v.nullable(v.string())),
	netPurchasePrice: v.optional(v.nullable(v.number()))
});

export const updateBundle = command(updateBundleSchema, async (input) => {
	const user = await requireAuth();
	const bundle = await prisma.assetBundle.findUniqueOrThrow({
		where: { id: input.bundleId },
		include: { template: true, assets: { select: { id: true } } }
	});
	await requireOrgInventory(bundle.template.organizationId);

	const data: {
		tag?: string | null;
		locationId?: string | null;
		netPurchasePrice?: number | null;
	} = {};
	if ('tag' in input) {
		data.tag = input.tag?.trim() || null;
		await assertBundleTagAvailable(data.tag, input.bundleId);
	}
	if (input.locationId) {
		const location = await prisma.location.findUniqueOrThrow({ where: { id: input.locationId } });
		if (!(await canPlaceAt(user.id, location, bundle.template.organizationId))) {
			appError(400, 'location_invalid');
		}
	}
	if ('locationId' in input) data.locationId = input.locationId ?? null;
	if ('netPurchasePrice' in input) data.netPurchasePrice = input.netPurchasePrice ?? null;

	const updated = await prisma.$transaction(async (tx) => {
		const result = await tx.assetBundle.update({
			where: { id: input.bundleId },
			data,
			include: {
				template: { include: { organization: { select: ORG_SUMMARY_SELECT }, category: true } },
				location: true
			}
		});
		if (input.locationId) {
			// The kits inside follow the kit they sit in.
			await tx.assetBundle.updateMany({
				where: { parentBundleId: input.bundleId },
				data: { locationId: input.locationId }
			});
			// `parent.bundleId` catches accessories whose own bundleId hasn't been
			// mirrored yet — an accessory is wherever its parent is either way.
			await tx.asset.updateMany({
				where: {
					OR: [
						{ bundleId: input.bundleId },
						{ parent: { bundleId: input.bundleId } },
						{ bundle: { parentBundleId: input.bundleId } },
						{ parent: { bundle: { parentBundleId: input.bundleId } } }
					]
				},
				data: { locationId: input.locationId }
			});
		}
		return result;
	});

	await getBundle(input.bundleId).refresh();
	await refreshEquipmentViews({
		organizationIds: [bundle.template.organizationId],
		assetIds: bundle.assets.map((a) => a.id),
		bundles: true
	});
	return updated;
});

const bundleAssetSchema = v.object({ bundleId: v.string(), assetId: v.string() });

const addAssetsToBundleSchema = v.object({
	bundleId: v.string(),
	// Several at once, in one transaction: "all 4" either lands in the case or
	// leaves it as it was, never three of them.
	assetIds: v.array(v.string()),
	// Other kits of the org to put inside this one (one level deep).
	bundleIds: v.optional(v.array(v.string())),
	// Set only after the user has been told what it means: the unit does not fit
	// what this bundle type holds, and putting it in changes the type for every
	// case of it. See `assertAdditionsFitType`.
	allowTypeChange: v.optional(v.boolean()),
	// Set when the picker showed which of the units sit in another kit and the
	// user picked them anyway: they move out of it in the same step.
	moveFromOtherBundles: v.optional(v.boolean())
});

export const addAssetsToBundle = command(
	addAssetsToBundleSchema,
	async ({ bundleId, assetIds, bundleIds = [], allowTypeChange, moveFromOtherBundles }) => {
		const user = await requireAuth();
		if (assetIds.length + bundleIds.length === 0) appError(400, 'assets_not_found');
		const { bundle, left } = await addToBundle(
			user.id,
			bundleId,
			{ assetIds, bundleIds },
			{ allowTypeChange, moveFromOtherBundles }
		);
		await refreshBundleViews(bundle, left);
		for (const innerId of bundleIds) await getBundle(innerId).refresh();
		return { bundleId, assetIds, bundleIds };
	}
);

const bundleInnerSchema = v.object({ bundleId: v.string(), innerBundleId: v.string() });

/** Takes a kit out of the kit it sits in, as a unit is taken out. */
export const removeInnerBundle = command(bundleInnerSchema, async ({ bundleId, innerBundleId }) => {
	const user = await requireAuth();
	const bundle = await removeBundleFromBundle(user.id, bundleId, innerBundleId);
	const inner = await prisma.assetBundle.findUniqueOrThrow({
		where: { id: innerBundleId },
		select: { id: true, templateId: true }
	});
	await refreshBundleViews(bundle, [inner]);
	return { bundleId, innerBundleId };
});

export const removeAssetFromBundle = command(bundleAssetSchema, async ({ bundleId, assetId }) => {
	const user = await requireAuth();
	const bundle = await removeUnitFromBundle(user.id, bundleId, assetId);
	// The kit is now short of it — which is what the type's spec is read against,
	// and why what it holds may have shrunk as well.
	await refreshBundleViews(bundle, []);
	return { bundleId, assetId };
});

/**
 * Everything that shows what a kit holds, after it changed — the kits units
 * came out of as well. Both `getAssets` variants: the bundle page and the
 * unfiltered Devices list read the argument-less one.
 */
async function refreshBundleViews(
	bundle: { id: string; templateId: string; template: { organizationId: string } },
	left: { id: string; templateId: string }[]
) {
	for (const from of left) {
		await getBundle(from.id).refresh();
		await getBundleTypeSpec(from.templateId).refresh();
	}
	const orgId = bundle.template.organizationId;
	await getBundleTypeSpec(bundle.templateId).refresh();
	await getBundle(bundle.id).refresh();
	await refreshEquipmentViews({ organizationIds: [orgId], bundles: true });
}

// ── Deleting a bundle ────────────────────────────────────────────────────────
// A case that was built by mistake, or one whose contents were never really in
// the pool. Distinct from `convertBundleToAccessories`, which keeps everything
// and only rearranges it: here the case stops existing, and the question is
// whether its contents outlive it.

/**
 * A booking that is still owed something — the three statuses the rest of this
 * file already reads as "spoken for" (see the retire guard in `updateAsset`).
 * RETURNED, DECLINED, CANCELLED and WITHDRAWN are history and hold nothing back.
 */
const OPEN_BOOKING_STATUSES = ['PENDING', 'APPROVED', 'CHECKED_OUT'];

const deleteBundleSchema = v.object({
	bundleId: v.string(),
	// What becomes of the units inside. No default on purpose: "delete the case"
	// is two different acts — putting twelve lamps back on the shelf, or striking
	// them off the inventory — and neither one is safe to guess at.
	assets: v.picklist(['keep', 'delete'])
});

/**
 * The same questions `deleteAsset` asks of one unit, asked of a whole case at
 * once and before anything is written. Half a case deleted is worse than none
 * of it, and whoever has to choose between keeping and deleting the units
 * should hear the reason on the first attempt rather than the fourth.
 */
async function assertMembersDeletable(
	userId: string,
	members: {
		id: string;
		assetTag: string | null;
		product: { name: string; manufacturer: { name: string } | null };
	}[]
) {
	const memberIds = members.map((m) => m.id);
	const [booked, moved, inspected, attached, offerLine, invoiceLine] = await Promise.all([
		prisma.productionItem.findFirst({
			where: { assetId: { in: memberIds } },
			include: { production: { select: PRODUCTION_NAME_SELECT } }
		}),
		prisma.assetTransaction.findFirst({
			where: { assetId: { in: memberIds }, action: { notIn: UNUSED_ASSET_ACTIONS } }
		}),
		prisma.inspection.findFirst({ where: { assetId: { in: memberIds } } }),
		// Only accessories that are *not* in the case. One hanging off another
		// member goes in the same breath and is no reason to refuse — which is the
		// one place this is laxer than `deleteAsset`, and deliberately so.
		prisma.asset.findFirst({
			where: { parentAssetId: { in: memberIds }, id: { notIn: memberIds } }
		}),
		prisma.offerItem.findFirst({ where: { assetId: { in: memberIds } } }),
		prisma.invoiceItem.findFirst({ where: { assetId: { in: memberIds } } })
	]);

	const label = (assetId: string | null) => {
		const member = members.find((m) => m.id === assetId);
		return member ? assetLabel(member) : (assetId ?? '');
	};

	if (booked) {
		const canSee = await productionVisibility(userId);
		appError(409, 'bundle_member_booked', [
			label(booked.assetId),
			visibleProductionName(booked.production, canSee)
		]);
	}
	if (moved) appError(409, 'bundle_member_history', [label(moved.assetId)]);
	if (inspected) appError(409, 'bundle_member_inspected', [label(inspected.assetId)]);
	if (offerLine || invoiceLine) {
		appError(409, 'bundle_member_billed', [label((offerLine ?? invoiceLine)!.assetId)]);
	}
	if (attached) {
		appError(409, 'bundle_member_has_accessories', [label(attached.parentAssetId)]);
	}
}

export const deleteBundle = command(deleteBundleSchema, async ({ bundleId, assets }) => {
	const bundle = await prisma.assetBundle.findUniqueOrThrow({
		where: { id: bundleId },
		include: {
			template: true,
			productionItems: { include: { production: { select: PRODUCTION_NAME_SELECT } } },
			assets: {
				select: {
					id: true,
					assetTag: true,
					product: { select: { name: true, manufacturer: { select: { name: true } } } }
				}
			}
		}
	});
	const user = await requireOrgInventory(bundle.template.organizationId);

	// A case somebody is counting on is not this org's to dissolve out from under
	// them, whichever answer was given about the units. The FK is SET NULL, so
	// nothing at the database level would have stopped it.
	//
	// Open bookings only — the same three statuses the rest of the app reads as
	// "still spoken for". A case that went out once in 2024 is booked *history*,
	// and refusing on that would mean no kit in an established pool could ever be
	// deleted; `convertBundleToAccessories` treats a past booking the same way.
	const booked = bundle.productionItems.find((item) => OPEN_BOOKING_STATUSES.includes(item.status));
	if (booked) {
		const canSee = await productionVisibility(user.id);
		appError(409, 'bundle_delete_booked', [visibleProductionName(booked.production, canSee)]);
	}

	if (assets === 'delete' && bundle.assets.length > 0) {
		await assertMembersDeletable(user.id, bundle.assets);
	}

	const organizationId = bundle.template.organizationId;
	const templateId = bundle.templateId;
	const memberIds = bundle.assets.map((a) => a.id);

	// The finished productions whose items are about to lose their bundle
	// snapshot. Filtered to the ones this user may open, because refreshing a
	// production they cannot read would be refused and fail a command whose
	// write has already gone through — the same reason `convertBundleToAccessories`
	// goes through `visibleProductionIds`.
	const productionIds = await visibleProductionIds(user.id, [
		...new Set(bundle.productionItems.map((item) => item.productionId))
	]);

	const templateGone = await prisma.$transaction(async (tx) => {
		if (assets === 'delete') {
			// Accessories in the case are members like any other, so a parent and
			// its cables go together; the FK between them is SET NULL and does not
			// care which row is removed first.
			await tx.asset.deleteMany({ where: { id: { in: memberIds } } });
		} else {
			// Every member's `bundleId` is nulled, accessories included, which is
			// what `syncAccessories` would have done one parent at a time.
			const left = await tx.asset.findMany({
				where: { bundleId },
				select: { id: true, parentAssetId: true }
			});
			await tx.asset.updateMany({ where: { bundleId }, data: { bundleId: null } });
			await logKitMoves(
				tx,
				user.id,
				'left',
				{ id: bundleId, name: await kitName(tx, bundleId), deleted: true },
				{
					assetIds: left.filter((a) => !a.parentAssetId).map((a) => a.id),
					accessoryIds: left.filter((a) => a.parentAssetId).map((a) => a.id)
				}
			);
		}
		// The bookings that are left are finished ones. They keep their items and
		// lose only the "this came out of case X" snapshot, which is what the FK
		// would have nulled anyway — done here so it is a stated act rather than
		// a side effect nobody wrote down.
		await tx.productionItem.updateMany({
			where: { sourceBundleId: bundleId },
			data: { sourceBundleId: null }
		});
		await tx.assetBundle.delete({ where: { id: bundleId } });
		// A type exists to tell two cases of one kit apart. With no case left
		// there is nothing to tell apart, and an entry nobody can reach would sit
		// in the list for ever — `convertBundleToAccessories` clears it on exactly
		// the same grounds.
		const remaining = await tx.assetBundle.count({ where: { templateId } });
		if (remaining > 0) return false;
		await tx.bundleTemplate.delete({ where: { id: templateId } });
		return true;
	});

	// Deliberately no `getBundle(bundleId).refresh()`: that query throws on a row
	// that is gone, and it would fail the command after the write went through.
	await Promise.all([
		...(templateGone ? [] : [getBundleTypeSpec(templateId).refresh()]),
		getLocations(organizationId).refresh(),
		refreshEquipmentViews({
			organizationIds: [organizationId],
			productionIds,
			bundles: true,
			inventory: true
		})
	]);

	return {
		templateId: templateGone ? null : templateId,
		deletedAssets: assets === 'delete' ? memberIds.length : 0,
		freedAssets: assets === 'keep' ? memberIds.length : 0
	};
});

export const deleteBundleTemplate = command(v.string(), async (templateId: string) => {
	const template = await prisma.bundleTemplate.findUniqueOrThrow({
		where: { id: templateId },
		include: { _count: { select: { instances: true } } }
	});
	await requireOrgInventory(template.organizationId);
	// Deleting the last case already takes its type with it, so what reaches
	// here is the leftover: a kit that was described and never built, or one
	// whose cases predate that rule.
	if (template._count.instances > 0) appError(409, 'bundle_template_in_use');

	await prisma.bundleTemplate.delete({ where: { id: templateId } });
	await Promise.all([
		refreshEquipmentViews({ organizationIds: [template.organizationId], bundles: true })
	]);
	return { id: templateId };
});

// ── Duplicating a bundle ─────────────────────────────────────────────────────
// A second identical case is an ordinary thing to need, and building it by hand
// means registering every unit and adding it one at a time. What a copy copies
// is the *composition*, not the units: a fixture is in one case at a time, so
// the copy's members have to be other physical units — either ones already on
// the shelf or newly registered ones. That is the same question the accessory
// fan-out asks, and it is asked the same way.

/** Enough of a source member to build its counterpart from. */
const BUNDLE_COPY_ASSET_SELECT = {
	id: true,
	productId: true,
	assetTag: true,
	parentAssetId: true,
	locationId: true,
	product: { select: { name: true, manufacturer: { select: { name: true } } } }
} satisfies Prisma.AssetSelect;

type BundleCopyAsset = Prisma.AssetGetPayload<{ select: typeof BUNDLE_COPY_ASSET_SELECT }>;

/** One unit the copy needs, described by the one it mirrors. */
type BundleCopySlot = {
	productId: string;
	name: string;
	manufacturerName: string | null;
	/** A tagged original begets a tagged copy. */
	tagged: boolean;
};

type BundleCopyMember = BundleCopySlot & {
	/**
	 * The source's inner kit this unit belongs to, or null for one of the outer
	 * kit's own. A copy that builds the inner kit afresh puts it there.
	 */
	innerKitId: string | null;
	/** Where the original lives, as the last fallback for its counterpart. */
	locationId: string;
	/** What hangs off the original, and therefore has to hang off the copy. */
	accessories: (BundleCopySlot & { count: number })[];
};

/**
 * What the copy has to contain. Accessories are folded into the member they
 * hang off rather than listed beside it: `assets` carries both, because an
 * accessory mirrors its parent's `bundleId`.
 */
function bundleCopyMembers(
	assets: BundleCopyAsset[],
	innerKitId: string | null = null
): BundleCopyMember[] {
	const byParent = new Map<string, BundleCopyAsset[]>();
	for (const asset of assets) {
		if (!asset.parentAssetId) continue;
		const list = byParent.get(asset.parentAssetId);
		if (list) list.push(asset);
		else byParent.set(asset.parentAssetId, [asset]);
	}

	const slotOf = (asset: BundleCopyAsset): BundleCopySlot => ({
		productId: asset.productId,
		name: asset.product.name,
		manufacturerName: asset.product.manufacturer?.name ?? null,
		tagged: asset.assetTag !== null
	});

	return assets
		.filter((asset) => asset.parentAssetId === null)
		.map((asset) => {
			const tally = new Map<string, BundleCopySlot & { count: number }>();
			for (const accessory of byParent.get(asset.id) ?? []) {
				const line = tally.get(accessory.productId);
				if (line) {
					line.count++;
					// Tagged if any of the originals is: a fleet whose cables carry
					// tags is one where somebody decided they should.
					line.tagged = line.tagged || accessory.assetTag !== null;
				} else {
					tally.set(accessory.productId, { ...slotOf(accessory), count: 1 });
				}
			}
			return {
				...slotOf(asset),
				innerKitId,
				locationId: asset.locationId,
				accessories: [...tally.values()]
			};
		});
}

type BundleCopyAllocation = {
	member: BundleCopyMember;
	/** Comes off the shelf, or null when one has to be registered. */
	take: StockUnit | null;
	/** What is still missing once whatever `take` arrived carrying is counted. */
	accessories: (BundleCopySlot & { take: StockUnit | null })[];
}[];

/**
 * Decide, for every unit every copy needs, whether it comes off the shelf or
 * has to be registered. Run by the dialog against the live pool to say what it
 * would do, and again inside the command's transaction to do it — one function,
 * so what somebody agreed to is what they get.
 *
 * All the copies are allocated in one go because they draw on one shelf: asking
 * for five copies where the pool covers two means two off the shelf and three
 * built, not five of whichever answer the first copy happened to get.
 */
async function allocateBundleCopy(
	client: Pick<typeof prisma, 'asset'>,
	args: {
		organizationId: string;
		/** What each copy needs, one list per copy: they differ once inner kits come off the shelf. */
		copies: BundleCopyMember[][];
		locationId: string;
		reuse: boolean;
	}
): Promise<BundleCopyAllocation[]> {
	const empty = () => new Map<string, StockUnit[]>();
	const copies = args.copies;

	// Members are served before accessories, and across every copy, because the
	// two draw on one shelf: a cable that is a member of the kit in its own right
	// is not also available to be bolted onto a fixture.
	const memberPool = args.reuse
		? await stockPool(client, {
				organizationId: args.organizationId,
				productIds: copies.flat().map((member) => member.productId),
				locationId: args.locationId,
				bundleId: null
			})
		: empty();

	const taken = copies.map((members) =>
		members.map((member) => ({
			member,
			take: memberPool.get(member.productId)?.shift() ?? null
		}))
	);

	// A unit that comes off the shelf already dressed keeps what it has; only
	// the difference is made up.
	const missing = taken.map((copy) =>
		copy.map(({ member, take }) => {
			const already = new Map<string, number>();
			for (const accessory of take?.accessories ?? []) {
				already.set(accessory.productId, (already.get(accessory.productId) ?? 0) + 1);
			}
			return member.accessories.flatMap((line) => {
				const short = line.count - (already.get(line.productId) ?? 0);
				return Array.from({ length: Math.max(0, short) }, () => line as BundleCopySlot);
			});
		})
	);

	const accessoryPool = args.reuse
		? await stockPool(client, {
				organizationId: args.organizationId,
				productIds: missing.flat(2).map((slot) => slot.productId),
				locationId: args.locationId,
				bundleId: null,
				bare: true,
				// Not the ones the members were just promised: when the dialog asks,
				// the write that would have excluded them hasn't happened.
				excludeIds: taken.flat().flatMap(({ take }) => (take ? [take.id] : []))
			})
		: empty();

	return taken.map((copy, copyIndex) =>
		copy.map(({ member, take }, index) => ({
			member,
			take,
			accessories: missing[copyIndex][index].map((slot) => ({
				...slot,
				take: accessoryPool.get(slot.productId)?.shift() ?? null
			}))
		}))
	);
}

// ── Inner kits ───────────────────────────────────────────────────────────────
// A kit holding kits (the PowerCon set in the FOH case) is copied with them:
// every copy gets a kit of each inner kit's type. With `reuse`, a free kit of
// that type comes off the shelf whole — one that sits in no other kit, holds
// none itself and has nothing out — and only where there is none is one built
// afresh, its units drawn from the same pool as the outer kit's own.

/** What the copy reads of the source and of its inner kits. */
const BUNDLE_COPY_SOURCE_SELECT = {
	id: true,
	templateId: true,
	locationId: true,
	netPurchasePrice: true,
	template: { select: { organizationId: true } },
	assets: {
		where: ACTIVE_ASSET_WHERE,
		select: BUNDLE_COPY_ASSET_SELECT,
		orderBy: ASSET_ORDER_BY
	},
	childBundles: {
		select: {
			id: true,
			templateId: true,
			netPurchasePrice: true,
			template: { select: { name: true, caption: true } },
			assets: {
				where: ACTIVE_ASSET_WHERE,
				select: BUNDLE_COPY_ASSET_SELECT,
				orderBy: ASSET_ORDER_BY
			}
		},
		orderBy: { id: 'asc' }
	}
} satisfies Prisma.AssetBundleSelect;

type BundleCopySource = Prisma.AssetBundleGetPayload<{
	select: typeof BUNDLE_COPY_SOURCE_SELECT;
}>;

type BundleCopyInnerKit = {
	id: string;
	templateId: string;
	name: string;
	netPurchasePrice: BundleCopySource['childBundles'][number]['netPurchasePrice'];
	members: BundleCopyMember[];
};

function bundleCopyInnerKits(source: BundleCopySource): BundleCopyInnerKit[] {
	return source.childBundles.map((kit) => ({
		id: kit.id,
		templateId: kit.templateId,
		name: withCaption(kit.template.name, kit.template.caption),
		netPurchasePrice: kit.netPurchasePrice,
		members: bundleCopyMembers(kit.assets, kit.id)
	}));
}

type BundleCopyPlan = {
	allocations: BundleCopyAllocation[];
	/** Per copy, per inner kit of the source: the free kit that goes in, or null to build one. */
	kits: { inner: BundleCopyInnerKit; take: { id: string } | null }[][];
};

/**
 * Decide every copy: which inner kits come off the shelf, then — for the
 * outer kit's own units and those of every inner kit built afresh — which
 * units do. One function for the dialog and the command, like
 * `allocateBundleCopy`.
 */
async function planBundleCopy(
	client: Pick<typeof prisma, 'asset' | 'assetBundle'>,
	args: {
		source: BundleCopySource;
		copies: number;
		locationId: string;
		reuse: boolean;
	}
): Promise<BundleCopyPlan> {
	const { source } = args;
	const innerKits = bundleCopyInnerKits(source);
	const members = bundleCopyMembers(source.assets);

	const kitPool = new Map<string, { id: string }[]>();
	if (args.reuse && innerKits.length > 0) {
		const free = await client.assetBundle.findMany({
			where: {
				templateId: { in: [...new Set(innerKits.map((kit) => kit.templateId))] },
				template: { organizationId: source.template.organizationId },
				parentBundleId: null,
				childBundles: { none: {} },
				id: { not: source.id },
				// A kit that is out somewhere cannot go into a case here.
				assets: { none: { status: 'CHECKED_OUT' } }
			},
			select: { id: true, templateId: true, locationId: true },
			orderBy: { id: 'asc' }
		});
		// The ones already on the copy's shelf first.
		free.sort(
			(a, b) => Number(b.locationId === args.locationId) - Number(a.locationId === args.locationId)
		);
		for (const kit of free) {
			const list = kitPool.get(kit.templateId);
			if (list) list.push({ id: kit.id });
			else kitPool.set(kit.templateId, [{ id: kit.id }]);
		}
	}

	const kits = Array.from({ length: args.copies }, () =>
		innerKits.map((inner) => ({ inner, take: kitPool.get(inner.templateId)?.shift() ?? null }))
	);
	const allocations = await allocateBundleCopy(client, {
		organizationId: source.template.organizationId,
		copies: kits.map((copy) => [
			...members,
			...copy.flatMap(({ inner, take }) => (take ? [] : inner.members))
		]),
		locationId: args.locationId,
		reuse: args.reuse
	});
	return { allocations, kits };
}

/** Per kit type, how many the copies need and how many come off the shelf whole. */
function bundleCopyKitSummary(kits: BundleCopyPlan['kits']) {
	const lines = new Map<
		string,
		{ templateId: string; name: string; needed: number; fromStock: number }
	>();
	for (const { inner, take } of kits.flat()) {
		const line = lines.get(inner.templateId) ?? {
			templateId: inner.templateId,
			name: inner.name,
			needed: 0,
			fromStock: 0
		};
		line.needed++;
		if (take) line.fromStock++;
		lines.set(inner.templateId, line);
	}
	return [...lines.values()].sort((a, b) => naturalCompare(a.name, b.name));
}

/** Per product, how many the copies need and how many of those the shelf covers. */
function bundleCopySummary(allocations: BundleCopyAllocation[]) {
	const lines = new Map<
		string,
		{
			productId: string;
			name: string;
			manufacturerName: string | null;
			needed: number;
			fromStock: number;
		}
	>();
	const count = (slot: BundleCopySlot, fromStock: boolean) => {
		const line = lines.get(slot.productId) ?? {
			productId: slot.productId,
			name: slot.name,
			manufacturerName: slot.manufacturerName,
			needed: 0,
			fromStock: 0
		};
		line.needed++;
		if (fromStock) line.fromStock++;
		lines.set(slot.productId, line);
	};

	for (const allocation of allocations) {
		for (const entry of allocation) {
			count(entry.member, entry.take !== null);
			for (const slot of entry.accessories) count(slot, slot.take !== null);
		}
	}

	const all = [...lines.values()].sort(
		(a, b) => b.needed - a.needed || naturalCompare(a.name, b.name)
	);
	return {
		needed: all.reduce((sum, line) => sum + line.needed, 0),
		fromStock: all.reduce((sum, line) => sum + line.fromStock, 0),
		lines: all
	};
}

/**
 * At most this many copies in one go. The ceiling is the transaction: every
 * unit is its own insert, because an accessory needs its parent's id and a tag
 * comes from a running allocator, so twenty copies of a thirty-piece kit is six
 * hundred round trips holding one transaction open. That is what
 * `BUNDLE_COPY_TIMEOUT_MS` is for, and this is what keeps it reachable.
 */
const MAX_BUNDLE_COPIES = 20;

/**
 * Prisma's default interactive-transaction budget is five seconds, which a kit
 * of any size blows through against a database that isn't on localhost.
 */
const BUNDLE_COPY_TIMEOUT_MS = 60_000;

const bundleCopyPlanSchema = v.object({
	bundleId: v.string(),
	copies: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_BUNDLE_COPIES))
});

/**
 * What the copy dialog puts in front of someone: what the new kits would
 * contain, and how much of it the pool can cover without registering anything.
 * Asked when the dialog opens, and again whenever the number of copies moves,
 * because it is a question about right now.
 */
export const getBundleCopyPlan = query(bundleCopyPlanSchema, async ({ bundleId, copies }) => {
	const user = await requireAuth();
	const source = await prisma.assetBundle.findUniqueOrThrow({
		where: { id: bundleId },
		select: BUNDLE_COPY_SOURCE_SELECT
	});

	const orgIds = await userOrgIds(user.id);
	if (!orgIds.includes(source.template.organizationId) && !(await isSystemAdmin(user.id))) {
		appError(403, 'unauthorized');
	}

	const locationId = source.locationId ?? source.assets[0]?.locationId ?? '';
	const [fromShelf, allNew] = await Promise.all([
		planBundleCopy(prisma, { source, copies, locationId, reuse: true }),
		planBundleCopy(prisma, { source, copies, locationId, reuse: false })
	]);
	const shelf = bundleCopySummary(fromShelf.allocations);
	const fresh = bundleCopySummary(allNew.allocations);
	const freeOf = new Map(shelf.lines.map((line) => [line.productId, line.fromStock]));
	return {
		/** Every unit the copies hold, inner kits' included, as if all were new. */
		needed: fresh.needed,
		/**
		 * Taking from stock: the units still to place once whole kits are taken,
		 * and how many of them the shelf covers.
		 */
		fromShelf: { needed: shelf.needed, fromStock: shelf.fromStock },
		lines: fresh.lines.map((line) => ({ ...line, fromStock: freeOf.get(line.productId) ?? 0 })),
		kits: bundleCopyKitSummary(fromShelf.kits)
	};
});

/**
 * Move a unit off the shelf into a kit, reporting whether it worked. Same
 * guard as `attachStockUnit` and for the same reason: the pool was read before
 * the write, so whoever put this unit in a case in the meantime wins, and the
 * caller registers a new one rather than emptying their case.
 */
async function claimIntoBundle(
	tx: AssetTx,
	userId: string,
	unitId: string,
	bundleId: string,
	locationId: string
): Promise<boolean> {
	const { count } = await tx.asset.updateMany({
		where: { id: unitId, bundleId: null, parentAssetId: null },
		data: { bundleId, locationId }
	});
	if (count !== 1) return false;
	// Whatever is bolted to it comes along — the kit ships as one thing.
	await syncAccessories(tx, unitId, { bundleId, locationId });
	await logKitMoves(
		tx,
		userId,
		'joined',
		{ id: bundleId },
		{ assetIds: [unitId], accessoryIds: await accessoryIdsFor(tx, [unitId]) }
	);
	return true;
}

const duplicateBundleSchema = v.object({
	bundleId: v.string(),
	/** How many copies to build. They are allocated together — see `allocateBundleCopy`. */
	copies: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_BUNDLE_COPIES))),
	/**
	 * The copy's own tag, and only meaningful for a single one: a tag names one
	 * physical case, so there is nothing sensible to do with it when five are
	 * being built. Same rule `createAssets` follows for a serial number.
	 */
	tag: v.optional(v.string()),
	locationId: v.optional(v.string()),
	/**
	 * Fill the copy from loose stock as far as it goes, registering only what is
	 * left over. Opt-in, so a caller that says nothing never empties a shelf by
	 * accident; the dialog does pre-select it, because a second case is usually
	 * assembled from gear that is already here.
	 */
	reuseExistingAssets: v.optional(v.boolean())
});

/**
 * Build further instances of a bundle type with the same contents. Each new kit
 * is an `AssetBundle` on the same `BundleTemplate` — name, description and
 * category are the type's and stay shared — carrying its own units.
 */
export const duplicateBundle = command(duplicateBundleSchema, async (data) => {
	const user = await requireAuth();
	const source = await prisma.assetBundle.findUniqueOrThrow({
		where: { id: data.bundleId },
		select: BUNDLE_COPY_SOURCE_SELECT
	});
	const organizationId = source.template.organizationId;
	await requireOrgInventory(organizationId);

	const copies = data.copies ?? 1;
	const tag = data.tag?.trim() || null;
	// Reachable from a stale page, so it says what to do rather than dropping the
	// tag on the floor or hanging it on an arbitrary one of the copies.
	if (tag && copies > 1) appError(400, 'bundle_copy_tag_single');
	await assertBundleTagAvailable(tag);

	if (data.locationId) {
		const location = await prisma.location.findUniqueOrThrow({ where: { id: data.locationId } });
		if (!(await canPlaceAt(user.id, location, organizationId))) appError(400, 'location_invalid');
	}

	// A kit with no location of its own leaves each unit where its counterpart is.
	const bundleLocationId = data.locationId ?? source.locationId ?? null;

	const result = await prisma.$transaction(
		async (tx) => {
			const inspection = await initialInspection(tx, organizationId);
			// A tagged original begets a tagged copy, where the org numbers its
			// units; elsewhere a copy is new hardware without a sticker yet.
			const tags = await tagAllocator(tx, organizationId);
			const copyTag = (tagged: boolean) => (tagged && tags.enabled ? tags.next() : null);

			// Every copy is allocated before any of it is written, so the shelf is
			// divided up once rather than raided copy by copy.
			const { allocations, kits } = await planBundleCopy(tx, {
				source,
				copies,
				locationId: bundleLocationId ?? source.assets[0]?.locationId ?? '',
				reuse: data.reuseExistingAssets === true
			});

			let reused = 0;
			let created = 0;
			let kitsReused = 0;
			const bundleIds: string[] = [];
			const touched: string[] = [];
			const touchedKits: string[] = [];

			for (const [copyIndex, allocation] of allocations.entries()) {
				const copy = await tx.assetBundle.create({
					data: {
						templateId: source.templateId,
						tag,
						locationId: bundleLocationId,
						// The instance's own price, which is what bills it as one line.
						netPurchasePrice: source.netPurchasePrice
					},
					select: { id: true }
				});
				bundleIds.push(copy.id);

				// The inner kits first, so the units built for one have a kit to go into.
				const innerCopyIds = new Map<string, string>();
				for (const { inner, take } of kits[copyIndex]) {
					if (take) {
						await moveBundleIntoBundle(
							tx,
							{
								id: copy.id,
								locationId: bundleLocationId,
								parentBundleId: null,
								template: { organizationId },
								_count: { childBundles: 0 }
							},
							take.id
						);
						kitsReused++;
						touchedKits.push(take.id);
						continue;
					}
					const innerCopy = await tx.assetBundle.create({
						data: {
							templateId: inner.templateId,
							parentBundleId: copy.id,
							locationId: bundleLocationId,
							netPurchasePrice: inner.netPurchasePrice
						},
						select: { id: true }
					});
					innerCopyIds.set(inner.id, innerCopy.id);
				}

				for (const entry of allocation) {
					const kitId = entry.member.innerKitId
						? innerCopyIds.get(entry.member.innerKitId)!
						: copy.id;
					const locationId = bundleLocationId ?? entry.take?.locationId ?? entry.member.locationId;
					let parent: AccessoryParent;

					if (
						entry.take &&
						(await claimIntoBundle(tx, user.id, entry.take.id, kitId, locationId))
					) {
						reused++;
						touched.push(entry.take.id);
						parent = { ...entry.take, locationId, bundleId: kitId };
					} else {
						const unit = await tx.asset.create({
							data: {
								organizationId,
								productId: entry.member.productId,
								locationId,
								assetTag: copyTag(entry.member.tagged),
								status: 'AVAILABLE',
								bundleId: kitId,
								...inspection(entry.member.productId),
								transactions: {
									create: [{ userId: user.id, action: 'CREATED', data: { type: 'CREATED' } }]
								}
							},
							select: {
								id: true,
								assetTag: true,
								product: { select: { name: true, manufacturer: { select: { name: true } } } }
							}
						});
						created++;
						parent = { ...unit, locationId, bundleId: kitId };
					}

					for (const slot of entry.accessories) {
						if (slot.take && (await attachStockUnit(tx, user.id, slot.take.id, parent))) {
							reused++;
							touched.push(slot.take.id);
							continue;
						}
						await createAccessoryRecord(tx, {
							userId: user.id,
							organizationId,
							productId: slot.productId,
							assetTag: copyTag(slot.tagged),
							inspection: inspection(slot.productId),
							parent
						});
						created++;
					}
				}
			}

			await tags.done();
			return { bundleIds, reused, created, kitsReused, touched, touchedKits };
		},
		{ timeout: BUNDLE_COPY_TIMEOUT_MS, maxWait: 15_000 }
	);

	await Promise.all([
		// A second case is what turns the type's composition into a spec the next
		// one has to match.
		getBundleTypeSpec(source.templateId).refresh(),
		getBundle(data.bundleId).refresh(),
		// The dialog counted the shelf and it has just been spent. Only the two
		// counts anyone lands on again are refreshed — it reopens at one, and a
		// refresh re-runs the query on the server, so sweeping every possible
		// count would cost more than the copy did.
		...[...new Set([1, copies])].map((n) =>
			getBundleCopyPlan({ bundleId: data.bundleId, copies: n }).refresh()
		),
		// Units that came off the shelf changed kit and possibly shelf, and the
		// products involved have less loose stock than they did. A kit that came
		// off the shelf now sits in the copy.
		refreshEquipmentViews({
			organizationIds: [organizationId],
			assetIds: result.touched,
			bundleIds: result.touchedKits,
			productIds: [
				...new Set(
					[source, ...source.childBundles].flatMap((kit) => kit.assets.map((a) => a.productId))
				)
			],
			bundles: true,
			inventory: true
		})
	]);

	return {
		bundleIds: result.bundleIds,
		reused: result.reused,
		created: result.created,
		kitsReused: result.kitsReused
	};
});

const convertBundleToAccessoriesSchema = v.object({
	bundleId: v.string(),
	mainAssetId: v.string()
});

/** Replace one physical bundle with a main device and its attached accessories. */
export const convertBundleToAccessories = command(
	convertBundleToAccessoriesSchema,
	async ({ bundleId, mainAssetId }) => {
		const user = await requireAuth();
		const bundle = await prisma.assetBundle.findUniqueOrThrow({
			where: { id: bundleId },
			include: {
				template: true,
				productionItems: { select: { productionId: true } },
				assets: {
					include: {
						product: { select: { name: true, manufacturer: { select: { name: true } } } }
					}
				},
				parentBundle: { select: { id: true, templateId: true } },
				childBundles: { select: { template: { select: { name: true, caption: true } } } }
			}
		});

		await requireOrgInventory(bundle.template.organizationId);

		// A device holds accessories, not kits, and silently letting the inner kits
		// fall out onto the shelf is not what anyone converting the case meant.
		if (bundle.childBundles.length > 0) {
			appError(409, 'bundle_convert_has_kits', [
				bundle.childBundles
					.map((kit) => withCaption(kit.template.name, kit.template.caption))
					.join(', ')
			]);
		}
		// An inner kit converted stays where it was: the device, and with it its
		// accessories, goes into the outer kit in the inner kit's place.
		const outer = bundle.parentBundle;

		if (bundle.assets.length < 2) {
			appError(409, 'bundle_too_small');
		}
		const main = bundle.assets.find((asset) => asset.id === mainAssetId);
		if (!main) appError(409, 'bundle_main_not_member');
		if (main.parentAssetId) {
			appError(409, 'bundle_main_is_accessory');
		}
		if (bundle.assets.some((asset) => asset.organizationId !== main.organizationId)) {
			appError(409, 'bundle_members_org_mismatch');
		}

		const newlyAttached = bundle.assets.filter(
			(asset) => asset.id !== main.id && asset.parentAssetId !== main.id
		);
		// The bundle may be lent to a production this user cannot open, and that
		// one keeps its booking but is not refreshed — see `visibleProductionIds`.
		const productionIds = await visibleProductionIds(user.id, [
			...new Set(bundle.productionItems.map((item) => item.productionId))
		]);
		await prisma.$transaction(async (tx) => {
			// Existing nested groups are deliberately flattened: after conversion the
			// selected device is the only parent and every other member follows it.
			await tx.asset.updateMany({
				where: { bundleId, id: { not: main.id } },
				data: {
					parentAssetId: main.id,
					bundleId: outer?.id ?? null,
					locationId: main.locationId
				}
			});
			await tx.asset.update({
				where: { id: main.id },
				data: { bundleId: outer?.id ?? null }
			});
			// A production booking remains intact, but it no longer points at a bundle
			// that will cease to exist. One made through the outer kit carries the
			// outer kit's id and still finds the units in it.
			await tx.productionItem.updateMany({
				where: { sourceBundleId: bundleId },
				data: { sourceBundleId: null }
			});
			for (const accessory of newlyAttached) {
				await tx.assetTransaction.create({
					data: {
						assetId: accessory.id,
						userId: user.id,
						action: 'ACCESSORY_ATTACHED',
						data: {
							type: 'ACCESSORY_ATTACHED',
							parentAssetId: main.id,
							parentLabel: assetLabel(main),
							convertedFromBundleId: bundleId
						}
					}
				});
			}
			await tx.assetBundle.delete({ where: { id: bundleId } });
			const remainingInstances = await tx.assetBundle.count({
				where: { templateId: bundle.templateId }
			});
			if (remainingInstances === 0) {
				await tx.bundleTemplate.delete({ where: { id: bundle.templateId } });
			}
		});

		await Promise.all([
			getAsset(main.id).refresh(),
			getAssetHistory(main.id).refresh(),
			...(outer
				? [getBundle(outer.id).refresh(), getBundleTypeSpec(outer.templateId).refresh()]
				: []),
			getProductAccessoryProfile({
				productId: main.productId,
				organizationId: main.organizationId
			}).refresh(),
			refreshEquipmentViews({
				organizationIds: [main.organizationId],
				assetIds: newlyAttached.map((asset) => asset.id),
				productionIds,
				bundles: true
			})
		]);

		return { assetId: main.id, accessories: bundle.assets.length - 1 };
	}
);

// ── Accessories ───────────────────────────────────────────────────────────────

// An accessory is an Asset attached to one parent Asset — see
// src/lib/server/services/accessories.ts. It stays a full asset because a power
// cable is DGUV equipment with its own inspection record; what follows the
// parent is where it lives, what kit it is in, and what it is booked onto.

/** Everything an attach or detach invalidates, on both ends of the relation. */
async function refreshAccessoryPair(
	organizationId: string,
	childId: string,
	parentId: string,
	parentProductId: string,
	bundleIds: (string | null)[]
) {
	await Promise.all([
		getAsset(childId).refresh(),
		getAsset(parentId).refresh(),
		getAssetHistory(childId).refresh(),
		getAssetHistory(parentId).refresh(),
		// What the parent's product carries changed for the whole fleet's worth of
		// it, which is what the "add to every unit" offer is computed from.
		getProductAccessoryProfile({ productId: parentProductId, organizationId }).refresh(),
		...[...new Set(bundleIds.filter((id) => id !== null))].map((id) =>
			getBundle(id as string).refresh()
		),
		refreshEquipmentViews({
			organizationIds: [organizationId],
			bundles: bundleIds.some((id) => id !== null)
		})
	]);
}

/**
 * What the org's units of one product carry, as a single answer for the product
 * rather than for any one unit. There is no table for this: an accessory hangs
 * off an individual asset, so a product-level profile can only be derived from
 * what the fleet actually looks like right now.
 *
 * Two surfaces need it. The asset detail page uses it to say that a unit's
 * siblings exist and can be given the same thing in one go; `createAssets` uses
 * it to give a newly registered unit what the others already have.
 */
async function productAccessoryProfile(productId: string, organizationId: string) {
	const units = await prisma.asset.findMany({
		where: { productId, organizationId, parentAssetId: null, ...ACTIVE_ASSET_WHERE },
		select: {
			id: true,
			accessories: {
				where: ACTIVE_ASSET_WHERE,
				select: {
					productId: true,
					assetTag: true,
					product: { select: { name: true, manufacturer: { select: { name: true } } } }
				}
			}
		}
	});

	type Tally = {
		productId: string;
		name: string;
		manufacturerName: string | null;
		unitsWith: number;
		tagged: number;
		total: number;
		/** How many units carry exactly N of this accessory. */
		countsPerUnit: Map<number, number>;
	};
	const byProduct = new Map<string, Tally>();

	for (const unit of units) {
		const here = new Map<string, number>();
		for (const acc of unit.accessories) {
			here.set(acc.productId, (here.get(acc.productId) ?? 0) + 1);
			let tally = byProduct.get(acc.productId);
			if (!tally) {
				tally = {
					productId: acc.productId,
					name: acc.product.name,
					manufacturerName: acc.product.manufacturer?.name ?? null,
					unitsWith: 0,
					tagged: 0,
					total: 0,
					countsPerUnit: new Map()
				};
				byProduct.set(acc.productId, tally);
			}
			tally.total++;
			if (acc.assetTag) tally.tagged++;
		}
		for (const [accProductId, n] of here) {
			const tally = byProduct.get(accProductId)!;
			tally.unitsWith++;
			tally.countsPerUnit.set(n, (tally.countsPerUnit.get(n) ?? 0) + 1);
		}
	}

	// How many of each of these the pool is holding loose right now: unattached,
	// carrying nothing of their own, not spoken for by a job, not in a case. It
	// is the number the create flow can offer to take instead of registering new
	// ones, and it belongs here because the surfaces that ask what the fleet
	// carries are exactly the ones that then have to decide where the next copy
	// comes from.
	const accessoryProductIds = [...byProduct.keys()];
	const freeStock = new Map<string, number>();
	if (accessoryProductIds.length > 0) {
		const rows = await prisma.asset.groupBy({
			by: ['productId'],
			where: {
				productId: { in: accessoryProductIds },
				organizationId,
				parentAssetId: null,
				bundleId: null,
				accessories: { none: {} },
				productionItems: { none: { status: { in: COMMITTED_ITEM_STATUSES } } },
				...BOOKABLE_ASSET_WHERE
			},
			_count: { _all: true }
		});
		for (const row of rows) freeStock.set(row.productId, row._count._all);
	}

	return {
		unitCount: units.length,
		accessories: [...byProduct.values()]
			.map((tally) => ({
				productId: tally.productId,
				freeStock: freeStock.get(tally.productId) ?? 0,
				name: tally.name,
				manufacturerName: tally.manufacturerName,
				unitsWith: tally.unitsWith,
				// The mode, not the mean. "Every unit has two power cables" is a fact
				// about a kit; an average of 1.6 of them is a fact about nothing, and
				// it is the number a copy has to be made from.
				perUnit: [...tally.countsPerUnit.entries()].sort(
					(a, b) => b[1] - a[1] || b[0] - a[0]
				)[0][0],
				// The whole spread, because `unitsWith` only answers "has one at
				// all". A unit carrying two brackets where the rest carry one is not
				// a fleet that already agrees, and saying it is would be a lie the
				// user can see out of the corner of their eye.
				distribution: [...tally.countsPerUnit.entries()]
					.map(([perUnit, units]) => ({ perUnit, units }))
					.sort((a, b) => a.perUnit - b.perUnit),
				// A copy is tagged if the ones already out there are. A fleet whose
				// cables carry tags is one where somebody decided they should.
				tagged: tally.tagged * 2 >= tally.total
			}))
			.sort((a, b) => b.unitsWith - a.unitsWith || naturalCompare(a.name, b.name))
	};
}

export type ProductAccessoryProfile = Awaited<ReturnType<typeof productAccessoryProfile>>;

export const getProductAccessoryProfile = query(
	v.object({ productId: v.string(), organizationId: v.string() }),
	async ({ productId, organizationId }) => {
		const user = await requireAuth();
		const orgIds = await userOrgIds(user.id);
		if (!orgIds.includes(organizationId) && !(await isSystemAdmin(user.id))) {
			appError(403, 'unauthorized');
		}
		return await productAccessoryProfile(productId, organizationId);
	}
);

// ── Giving every unit of a product the same accessory ────────────────────────
// Adding a power cable to each of twenty fixtures one unit at a time is forty
// clicks and a list to keep in your head of which ones you have done. The
// fan-out below does it in one, and the interesting question it has to answer
// is where the copies come from.
//
// Each unit gets its *own* accessory assets rather than a shared one — that is
// what an accessory is here, a full asset with its own tag and its own DGUV
// record, and a cable in the case of fixture 12 is not the cable in the case of
// fixture 13. But "its own" does not mean "newly invented": a pool that already
// holds twenty brackets on a shelf should end up with those twenty brackets
// bolted onto the fixtures, not with forty brackets on the books. Which of the
// two it is, is the user's call — `reuseExisting` — because only they know
// whether the shelf stock is the same physical thing they are describing.

/**
 * What one run of the fan-out would do, worked out before anything is written:
 * which units are short, by how many, and which free units of the accessory
 * product could cover it.
 *
 * Shared by the command and the query the dialog asks, so the count offered to
 * the user is produced by the same rule that will spend it.
 */
async function accessoryFanoutPlan(args: {
	organizationId: string;
	parentProductId: string;
	accessoryProductId: string;
	perUnit: number;
}) {
	// Only units that can hold an accessory: active, and not accessories
	// themselves. `accessories` is narrowed to the one product so its length is
	// the count this run is topping up.
	const units = await prisma.asset.findMany({
		where: {
			productId: args.parentProductId,
			organizationId: args.organizationId,
			parentAssetId: null,
			...ACTIVE_ASSET_WHERE
		},
		select: {
			...STOCK_UNIT_SELECT,
			accessories: {
				where: { productId: args.accessoryProductId, ...ACTIVE_ASSET_WHERE },
				select: { id: true }
			}
		},
		orderBy: ASSET_ORDER_BY
	});

	const todo = units
		.map((unit) => ({ unit, missing: args.perUnit - unit.accessories.length }))
		.filter(({ missing }) => missing > 0);
	const missing = todo.reduce((sum, t) => sum + t.missing, 0);

	// Stock that could be bolted on instead of bought twice. Bookable rather than
	// merely active: `UNAVAILABLE` means the unit isn't actually here — lent out,
	// missing — and pretending it is now part of a fixture's kit would put it on
	// a packing list. One already booked on a job is spoken for too, and would
	// otherwise travel twice, once as itself and once as somebody's accessory.
	const kits = [...new Set(todo.map(({ unit }) => unit.bundleId).filter((id) => id !== null))];
	const pool =
		missing === 0
			? []
			: await prisma.asset.findMany({
					where: {
						productId: args.accessoryProductId,
						organizationId: args.organizationId,
						parentAssetId: null,
						accessories: { none: {} },
						productionItems: { none: { status: { in: COMMITTED_ITEM_STATUSES } } },
						// Loose, or already in a kit one of the targets is in — see
						// `claimReusable` for why anything else is somebody else's decision.
						OR: [{ bundleId: null }, { bundleId: { in: kits as string[] } }],
						...BOOKABLE_ASSET_WHERE
					},
					select: STOCK_UNIT_SELECT,
					orderBy: ASSET_ORDER_BY
				});

	return { units, todo, missing, pool };
}

/**
 * Take the free unit that best fits this target, or nothing. Mutates `pool`:
 * a bracket handed to fixture 12 is not available to fixture 13.
 *
 * A candidate already in a kit can only go to a unit in that same kit — an
 * accessory takes its parent's kit, so moving it anywhere else is a decision
 * about the kit's contents and not one to make on somebody's behalf. Location
 * is a preference rather than a rule: attaching relocates the unit, which is
 * right when the bracket is on the same shelf and merely optimistic when it is
 * in another warehouse, so same-location stock goes first.
 */
function claimReusable(
	pool: StockUnit[],
	unit: { locationId: string; bundleId: string | null }
): StockUnit | null {
	let fallback = -1;
	for (let i = 0; i < pool.length; i++) {
		const candidate = pool[i];
		if (candidate.bundleId !== null && candidate.bundleId !== unit.bundleId) continue;
		if (candidate.locationId === unit.locationId) return pool.splice(i, 1)[0];
		if (fallback < 0) fallback = i;
	}
	return fallback < 0 ? null : pool.splice(fallback, 1)[0];
}

const accessoryFanoutQuerySchema = v.object({
	organizationId: v.string(),
	parentProductId: v.string(),
	productId: v.string(),
	perUnit: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(20))
});

/**
 * The numbers the fan-out dialog puts in front of someone: how much is missing
 * across the fleet, and how much of it the pool could cover from stock. Asked
 * for only when the dialog opens, because it is a question about right now —
 * the shelf empties while a page is left open.
 */
export const getAccessoryFanoutPlan = query(accessoryFanoutQuerySchema, async (input) => {
	const user = await requireAuth();
	const orgIds = await userOrgIds(user.id);
	if (!orgIds.includes(input.organizationId) && !(await isSystemAdmin(user.id))) {
		appError(403, 'unauthorized');
	}
	if (input.productId === input.parentProductId) appError(409, 'product_accessory_self');

	const plan = await accessoryFanoutPlan({
		organizationId: input.organizationId,
		parentProductId: input.parentProductId,
		accessoryProductId: input.productId,
		perUnit: input.perUnit
	});

	// Counted the way the command will spend it, kit rule and all, so the dialog
	// can't promise a bracket that turns out to be locked into another case.
	const pool = [...plan.pool];
	let reusable = 0;
	for (const { unit, missing } of plan.todo) {
		for (let n = 0; n < missing; n++) {
			if (!claimReusable(pool, unit)) break;
			reusable++;
		}
	}

	return {
		unitCount: plan.units.length,
		unitsTouched: plan.todo.length,
		missing: plan.missing,
		reusable
	};
});

const addProductAccessoriesSchema = v.object({
	organizationId: v.string(),
	/** The product whose every unit is getting one — not the accessory's own. */
	parentProductId: v.string(),
	...productRefSchema,
	perUnit: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(20)),
	noAssetTag: v.optional(v.boolean()),
	/**
	 * Attach free units the pool already holds before registering any new ones.
	 * Off by default, and asked rather than assumed: whether the brackets on the
	 * shelf are the brackets that belong on these fixtures is a fact about the
	 * warehouse that no query can settle.
	 */
	reuseExisting: v.optional(v.boolean())
});

/**
 * Give every unit of a product the same accessory — see the note above for
 * where the copies come from.
 *
 * It tops up rather than adding blindly: `perUnit` is the number each unit
 * should end with, so running it twice does nothing the second time and a unit
 * that already has one of two gets the one it is missing.
 */
export const addProductAccessories = command(addProductAccessoriesSchema, async (data) => {
	const user = await requireAuth();
	await requireOrgInventory(data.organizationId);

	const accessoryProductId = await resolveProductRef(data, data.organizationId, user.id);
	if (accessoryProductId === data.parentProductId) {
		appError(409, 'product_accessory_self');
	}

	const plan = await accessoryFanoutPlan({
		organizationId: data.organizationId,
		parentProductId: data.parentProductId,
		accessoryProductId,
		perUnit: data.perUnit
	});
	if (plan.units.length === 0) appError(409, 'product_no_units_in_org');

	const { todo } = plan;
	const pool = data.reuseExisting ? [...plan.pool] : [];

	const { createdIds, reusedIds } = await prisma.$transaction(async (tx) => {
		const inspection = await initialInspection(tx, data.organizationId);
		const tags = await tagAllocator(tx, data.organizationId);

		const created: string[] = [];
		const reused: string[] = [];
		for (const { unit, missing } of todo) {
			for (let n = 0; n < missing; n++) {
				const claimed = claimReusable(pool, unit);
				if (claimed && (await attachStockUnit(tx, user.id, claimed.id, unit))) {
					reused.push(claimed.id);
					continue;
				}
				const record = await createAccessoryRecord(tx, {
					userId: user.id,
					organizationId: data.organizationId,
					productId: accessoryProductId,
					// Numbered like the units it copies, where the org numbers at all.
					assetTag: data.noAssetTag || !tags.enabled ? null : tags.next(),
					inspection: inspection(accessoryProductId),
					parent: unit
				});
				created.push(record.id);
			}
		}
		await tags.done();
		return { createdIds: created, reusedIds: reused };
	});

	const touchedBundles = [
		...new Set(todo.map(({ unit }) => unit.bundleId).filter((id) => id !== null))
	] as string[];
	await Promise.all([
		refreshEquipmentViews({
			organizationIds: [data.organizationId],
			// A reused unit has its own page, and it has just changed parent, kit
			// and possibly shelf on all of them.
			assetIds: [...todo.map(({ unit }) => unit.id), ...reusedIds],
			bundleIds: touchedBundles,
			productIds: [data.parentProductId],
			bundles: touchedBundles.length > 0,
			inventory: true,
			// A product named in the form is created on the way — see `resolveProductRef`.
			products: true
		}),
		// The dialog that asked for this counted the shelf; it has just been spent.
		getAccessoryFanoutPlan({
			organizationId: data.organizationId,
			parentProductId: data.parentProductId,
			productId: accessoryProductId,
			perUnit: data.perUnit
		}).refresh()
	]);

	return {
		created: createdIds.length,
		reused: reusedIds.length,
		unitsTouched: todo.length,
		unitsSkipped: plan.units.length - todo.length
	};
});

const accessoryLinkSchema = v.object({ parentId: v.string(), assetId: v.string() });

export const attachAccessory = command(accessoryLinkSchema, async ({ parentId, assetId }) => {
	const user = await requireAuth();

	if (parentId === assetId) appError(400, 'accessory_self');

	const labelInclude = {
		assetTag: true,
		productId: true,
		product: { select: { name: true, manufacturer: { select: { name: true } } } }
	};

	const [parent, asset] = await Promise.all([
		prisma.asset.findUniqueOrThrow({
			where: { id: parentId },
			select: {
				id: true,
				status: true,
				organizationId: true,
				locationId: true,
				bundleId: true,
				parentAssetId: true,
				...labelInclude
			}
		}),
		prisma.asset.findUniqueOrThrow({
			where: { id: assetId },
			select: {
				id: true,
				status: true,
				organizationId: true,
				bundleId: true,
				parentAssetId: true,
				accessories: { select: { id: true }, take: 1 },
				bundle: { select: { template: { select: { name: true } } } },
				...labelInclude
			}
		})
	]);

	await requireOrgInventory(parent.organizationId);

	// Rule 1 of the feature, guard by guard. Every one of these is reachable
	// from a stale page, so each says what to do rather than just refusing.
	if (isRetiredStatus(parent.status) || isRetiredStatus(asset.status)) {
		appError(409, 'asset_retired_no_attach');
	}
	if (parent.organizationId !== asset.organizationId) {
		appError(409, 'accessory_org_mismatch');
	}
	if (parent.parentAssetId) {
		appError(409, 'accessory_nested');
	}
	if (asset.accessories.length > 0) {
		appError(409, 'accessory_has_accessories');
	}
	if (asset.parentAssetId && asset.parentAssetId !== parentId) {
		appError(409, 'accessory_already_attached');
	}
	// It follows the parent into a kit; it can't arrive carrying a different one.
	if (asset.bundleId && asset.bundleId !== parent.bundleId) {
		appError(409, 'accessory_in_bundle', [asset.bundle?.template.name ?? '']);
	}

	await prisma.asset.update({
		where: { id: assetId },
		data: {
			parentAssetId: parentId,
			locationId: parent.locationId,
			bundleId: parent.bundleId
		}
	});

	await prisma.assetTransaction.create({
		data: {
			assetId,
			userId: user.id,
			action: 'ACCESSORY_ATTACHED',
			data: {
				type: 'ACCESSORY_ATTACHED',
				parentAssetId: parentId,
				parentLabel: assetLabel(parent)
			}
		}
	});

	await refreshAccessoryPair(parent.organizationId, assetId, parentId, parent.productId, [
		parent.bundleId,
		asset.bundleId
	]);
	return { parentId, assetId };
});

export const detachAccessory = command(v.string(), async (assetId: string) => {
	const user = await requireAuth();

	const asset = await prisma.asset.findUniqueOrThrow({
		where: { id: assetId },
		select: {
			id: true,
			organizationId: true,
			bundleId: true,
			parentAssetId: true,
			parent: {
				select: {
					assetTag: true,
					productId: true,
					product: { select: { name: true, manufacturer: { select: { name: true } } } }
				}
			}
		}
	});
	if (!asset.parentAssetId || !asset.parent) appError(409, 'not_an_accessory');

	await requireOrgInventory(asset.organizationId);

	// It was only ever in that kit through the parent, so it leaves with the
	// relation. Its location stays: detaching a cable doesn't move it.
	await prisma.asset.update({
		where: { id: assetId },
		data: { parentAssetId: null, bundleId: null }
	});

	await prisma.assetTransaction.create({
		data: {
			assetId,
			userId: user.id,
			action: 'ACCESSORY_DETACHED',
			data: {
				type: 'ACCESSORY_DETACHED',
				parentAssetId: asset.parentAssetId,
				parentLabel: assetLabel(asset.parent)
			}
		}
	});

	await refreshAccessoryPair(
		asset.organizationId,
		assetId,
		asset.parentAssetId,
		asset.parent.productId,
		[asset.bundleId]
	);
	return { assetId };
});

// ── CSV Import ────────────────────────────────────────────────────────────────

const importRowSchema = v.object({
	manufacturerName: v.string(),
	productName: v.string(),
	categoryId: v.optional(v.string()),
	serialNumber: v.optional(v.string()),
	assetTag: v.optional(v.string())
});

const importAssetsSchema = v.object({
	organizationId: v.string(),
	locationId: v.string(),
	rows: v.array(importRowSchema)
});

export type ImportResult = {
	created: number;
	skipped: number;
	errors: { rowIndex: number; message: string }[];
};

export const importAssets = command(importAssetsSchema, async (data): Promise<ImportResult> => {
	const user = await requireAuth();
	await requireOrgInventory(data.organizationId, 'asset_create_forbidden');

	const location = await prisma.location.findUniqueOrThrow({ where: { id: data.locationId } });
	if (!(await canPlaceAt(user.id, location, data.organizationId)))
		appError(400, 'location_invalid');

	const org = await prisma.organization.findUniqueOrThrow({
		where: { id: data.organizationId },
		select: { assetIdPrefix: true, autoAssetTags: true }
	});
	const prefix = org.assetIdPrefix;

	// A blank tag cell is the org's next number where it numbers its units, and
	// no tag elsewhere. One short transaction per tag: the import goes row by
	// row and carries on past a bad one, so it cannot hold one open throughout.
	const drawTag = () =>
		prisma.$transaction(async (tx) => {
			const tags = await tagAllocator(tx, data.organizationId);
			const tag = tags.next();
			await tags.done();
			return tag;
		});

	// Upsert manufacturers (case-insensitive)
	const manufacturerCache = new Map<string, string>();
	for (const row of data.rows) {
		const key = row.manufacturerName.trim().toLowerCase();
		if (!key || manufacturerCache.has(key)) continue;
		let m = await prisma.manufacturer.findFirst({
			where: { name: { equals: row.manufacturerName.trim(), mode: 'insensitive' } }
		});
		if (!m) m = await prisma.manufacturer.create({ data: { name: row.manufacturerName.trim() } });
		manufacturerCache.set(key, m.id);
	}
	// A blank manufacturer column is a product with no maker, not a missing one.
	const manufacturerOf = (row: { manufacturerName: string }) => {
		const key = row.manufacturerName.trim().toLowerCase();
		return key ? manufacturerCache.get(key) : null;
	};

	// Upsert products (case-insensitive, keyed by name+manufacturerId)
	const productCache = new Map<string, string>();
	const seenProducts = new Set<string>();
	for (const row of data.rows) {
		const manufacturerId = manufacturerOf(row);
		if (manufacturerId === undefined) continue;
		const prodKey = `${row.productName.trim().toLowerCase()}::${manufacturerId ?? ''}`;
		if (seenProducts.has(prodKey)) continue;
		seenProducts.add(prodKey);
		let p = await prisma.product.findFirst({
			where: { name: { equals: row.productName.trim(), mode: 'insensitive' }, manufacturerId }
		});
		if (!p) {
			if (!row.categoryId) continue;
			p = await prisma.product.create({
				data: {
					name: row.productName.trim(),
					manufacturerId,
					categoryId: row.categoryId,
					createdById: user.id
				}
			});
		}
		productCache.set(prodKey, p.id);
	}

	let created = 0;
	const skipped = 0;
	const errors: { rowIndex: number; message: string }[] = [];

	for (let i = 0; i < data.rows.length; i++) {
		const row = data.rows[i];
		try {
			const manufacturerId = manufacturerOf(row);
			if (manufacturerId === undefined) {
				errors.push({ rowIndex: i, message: `Manufacturer "${row.manufacturerName}" not found` });
				continue;
			}
			const prodKey = `${row.productName.trim().toLowerCase()}::${manufacturerId ?? ''}`;
			const productId = productCache.get(prodKey);
			if (!productId) {
				errors.push({
					rowIndex: i,
					message: row.categoryId
						? `Product "${row.productName}" could not be created`
						: `Product "${row.productName}" not found — no category provided to create it`
				});
				continue;
			}

			// Resolve asset tag (serves as unique ID)
			const rowTag = row.assetTag?.trim() || null;
			let resolvedTag: string | null;
			if (rowTag) {
				if (!rowTag.startsWith(prefix)) {
					errors.push({
						rowIndex: i,
						message: `Asset tag "${rowTag}" must start with org prefix "${prefix}"`
					});
					continue;
				}
				const existing = await prisma.asset.findUnique({ where: { assetTag: rowTag } });
				if (existing) {
					errors.push({ rowIndex: i, message: `Asset tag "${rowTag}" already exists` });
					continue;
				}
				resolvedTag = rowTag;
			} else {
				resolvedTag = org.autoAssetTags ? await drawTag() : null;
			}
			await prisma.asset.create({
				data: {
					organizationId: data.organizationId,
					productId,
					locationId: data.locationId,
					serialNumber: row.serialNumber?.trim() || null,
					assetTag: resolvedTag,
					status: 'AVAILABLE',
					transactions: {
						create: { userId: user.id, action: 'CREATED', data: { type: 'CREATED' } }
					}
				}
			});
			created++;
		} catch (err) {
			errors.push({ rowIndex: i, message: (err as Error).message });
		}
	}

	if (created > 0) {
		await refreshAfterUnitsCreated(data.organizationId, [...productCache.values()], {
			products: true
		});
		await getManufacturers().refresh();
	}

	return { created, skipped, errors };
});

// ── Generated previews: instance-wide regeneration ───────────────────────────
//
// `ensureBundleImage`/`ensureAssetImage` only redraw when a bundle's contents
// changed, which is right: a preview costs an object-store round trip per photo.
// So a change to how they are *drawn* leaves every stored image stale until
// something else happens to touch it. Bumping the fingerprint's version string
// invalidates them, but only lazily, one page view at a time.
//
// This pair is the eager version, for an admin who wants the whole estate
// redrawn now. It is deliberately split into a list and a per-item command
// rather than one long-running call: the work is entirely I/O against the
// object store, a few hundred bundles take minutes, and a single request would
// give the browser nothing to show and a proxy something to time out. The
// client walks the list and knows exactly how far along it is.

export const listGeneratedPreviews = query(async () => {
	await requireSystemAdmin();
	const [bundles, assets] = await Promise.all([
		prisma.assetBundle.findMany({ select: { id: true }, orderBy: { id: 'asc' } }),
		// Only units that have accessories have a preview at all — for anything
		// else `ensureAssetImage` returns null and there is nothing to redraw.
		prisma.asset.findMany({
			where: { accessories: { some: {} } },
			select: { id: true },
			orderBy: { id: 'asc' }
		})
	]);
	return [
		...bundles.map((bundle) => ({ kind: 'bundle' as const, id: bundle.id })),
		...assets.map((asset) => ({ kind: 'asset' as const, id: asset.id }))
	];
});

export const regenerateGeneratedPreview = command(
	v.object({ kind: v.picklist(['bundle', 'asset']), id: v.string() }),
	async ({ kind, id }) => {
		await requireSystemAdmin();
		if (kind === 'bundle') {
			const bundle = await prisma.assetBundle.findUniqueOrThrow({
				where: { id },
				include: {
					template: { select: { featuredProducts: FEATURED_PRODUCTS_SELECT } },
					assets: { include: { product: true } }
				}
			});
			await ensureBundleImage(bundle, true);
			return;
		}
		const asset = await prisma.asset.findUniqueOrThrow({
			where: { id },
			include: { product: true, accessories: { include: { product: true } } }
		});
		await ensureAssetImage(asset, true);
	}
);

/**
 * Which other units already carry this serial number, for the warning the asset
 * forms show while it is being typed. Scanning resolves a serial only when it
 * belongs to exactly one unit (see `resolveScannedCode`), so a duplicate is
 * worth saying out loud — but it is a warning, not a refusal: two devices
 * really do sometimes arrive with the same number on the label, and the asset
 * tag is what the system identifies a unit by regardless.
 */
export const getSerialNumberUse = query(
	v.object({
		serialNumber: v.string(),
		/** The unit being edited, which is not a duplicate of itself. */
		excludeAssetId: v.optional(v.string())
	}),
	async ({ serialNumber, excludeAssetId }) => {
		const user = await requireAuth();
		return await assetsWithSerial(user.id, serialNumber, { excludeAssetId, take: 5 });
	}
);
