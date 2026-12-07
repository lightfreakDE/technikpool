import { describe, expect, it } from 'vitest';
import { LIGHT_CATEGORY_ID, POWER_CATEGORY_ID, portNames, suggestPortSignal } from './ports.ts';

const categories = [
	{ id: POWER_CATEGORY_ID, cableInputGender: 'male' },
	{ id: LIGHT_CATEGORY_ID, cableInputGender: 'male' }
];
const audio = 'catg_audio';

describe('portNames', () => {
	const line = (count: number, extra: { label?: string; namePattern?: string } = {}) => ({
		count,
		connectorName: 'XLR3 F',
		...extra
	});

	it('counts # from 1, or from the number written after it', () => {
		expect(portNames(line(3, { namePattern: 'In #' }))).toEqual(['In 1', 'In 2', 'In 3']);
		expect(portNames(line(2, { namePattern: 'Out #9' }))).toEqual(['Out 9', 'Out 10']);
		expect(portNames(line(2, { namePattern: 'Ch #A' }))).toEqual(['Ch 1A', 'Ch 2A']);
	});

	it('runs @ through letters, past Z like spreadsheet columns', () => {
		expect(portNames(line(3, { namePattern: 'AES50 @' }))).toEqual([
			'AES50 A',
			'AES50 B',
			'AES50 C'
		]);
		expect(portNames(line(28, { namePattern: '@' })).slice(25)).toEqual(['Z', 'AA', 'AB']);
	});

	it('numbers the label, else the connector, when there is no pattern', () => {
		expect(portNames(line(1, { label: 'DMX In' }))).toEqual(['DMX In']);
		expect(portNames(line(2, { label: 'DMX Out' }))).toEqual(['DMX Out 1', 'DMX Out 2']);
		expect(portNames(line(2))).toEqual(['XLR3 F 1', 'XLR3 F 2']);
		// A pattern without a placeholder is a name like a label.
		expect(portNames(line(1, { label: 'x', namePattern: 'Main L' }))).toEqual(['Main L']);
	});

	it('never names fewer than one port', () => {
		expect(portNames(line(0, { namePattern: 'In #' }))).toEqual(['In 1']);
	});
});

describe('suggestPortSignal', () => {
	const c = (
		name: string,
		extra: { family?: string; gender?: string; categoryId?: string } = {}
	) => ({
		name,
		...extra
	});

	it('takes power and DMX from the department rule', () => {
		expect(
			suggestPortSignal(c('Schuko M', { categoryId: POWER_CATEGORY_ID }), audio, categories)
		).toBe('power');
		expect(suggestPortSignal(c('XLR5 M', { gender: 'male' }), LIGHT_CATEGORY_ID, categories)).toBe(
			'dmx'
		);
	});

	it('goes by the family otherwise', () => {
		expect(suggestPortSignal(c('XLR3 F'), audio, categories)).toBe('audio');
		expect(suggestPortSignal(c('etherCON'), audio, categories)).toBe('ethernet');
		expect(suggestPortSignal(c('RJ45 F'), null, categories)).toBe('ethernet');
		expect(suggestPortSignal(c('BNC F'), null, categories)).toBe('sdi');
		expect(suggestPortSignal(c('HDMI A'), null, categories)).toBe('hdmi');
		expect(suggestPortSignal(c('NL4', { family: 'speakON' }), audio, categories)).toBe('speaker');
		expect(suggestPortSignal(c('Toslink'), null, categories)).toBeNull();
	});
});
