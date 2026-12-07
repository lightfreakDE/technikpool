import { prisma } from '#lib/server/auth.js';

/** One DMX mode of a fixture as the forms send it — see `DmxMode`. */
export type DmxModeInput = { name: string; channels: number };

/**
 * The whole list of a product's modes as the catalog log records it. Modes
 * have no ids a revert would need: they are written wholesale, like a panel.
 */
export async function dmxModeSnapshot(productId: string): Promise<DmxModeInput[]> {
	const modes = await prisma.dmxMode.findMany({
		where: { productId },
		orderBy: { sortOrder: 'asc' },
		select: { name: true, channels: true }
	});
	return modes.map((m) => ({ name: m.name, channels: m.channels }));
}

/** Whether two lists are the same. Order counts: the first mode is the one a plan starts with. */
export function sameDmxModes(a: readonly DmxModeInput[], b: readonly DmxModeInput[]): boolean {
	return (
		a.length === b.length && a.every((m, i) => m.name === b[i].name && m.channels === b[i].channels)
	);
}

/**
 * Trims names, drops lines without one, and keeps the first of two lines with
 * the same name — a plan picks a mode by name, so two "8ch" would be one.
 */
export function normalizeDmxModes(modes: readonly DmxModeInput[]): DmxModeInput[] {
	const seen = new Set<string>();
	const out: DmxModeInput[] = [];
	for (const m of modes) {
		const name = m.name.trim();
		const key = name.toLowerCase();
		if (!name || seen.has(key)) continue;
		seen.add(key);
		out.push({ name, channels: Math.min(512, Math.max(1, Math.round(m.channels))) });
	}
	return out;
}

/** Replaces a product's modes, wholesale like `writePorts`. */
export async function writeDmxModes(productId: string, modes: readonly DmxModeInput[]) {
	await prisma.$transaction(async (tx) => {
		await tx.dmxMode.deleteMany({ where: { productId } });
		await tx.dmxMode.createMany({
			data: modes.map((m, sortOrder) => ({ ...m, productId, sortOrder }))
		});
	});
}
