import { describe, expect, it } from 'vitest';
import {
	isYoutubeTimeRange,
	parseYoutubeTimestamp,
	resolveYoutubeTimeRange
} from './youtubeTimeRange.mjs';

describe('YouTube time ranges', () => {
	it.each([
		[' 0:30 ', 30_000_000],
		['75:05', 4_505_000_000],
		['1:02:03', 3_723_000_000],
		['00:00', 0]
	])('parses %s as integer microseconds', (input, expected) => {
		expect(parseYoutubeTimestamp(input)).toBe(expected);
	});

	it.each([
		'30',
		'1:2',
		'0:60',
		'1:60:00',
		'1:00:60',
		'-0:01',
		'+0:03',
		'0:04.1',
		'00:00:00:01',
		'99999999999999:00'
	])('rejects invalid timestamp %s', (input) => expect(parseYoutubeTimestamp(input)).toBeNull());

	it('resolves empty and one-sided inputs without losing a fractional source end', () => {
		expect(resolveYoutubeTimeRange('', '', 60_250_000)).toEqual({});
		expect(resolveYoutubeTimeRange('0:30', '', 60_250_000)).toEqual({
			range: { startUs: 30_000_000, endUs: 60_250_000 }
		});
		expect(resolveYoutubeTimeRange('', '0:45', 60_250_000)).toEqual({
			range: { startUs: 0, endUs: 45_000_000 }
		});
	});

	it('rejects malformed fields, reversed bounds, and ends beyond the source or limit', () => {
		expect(resolveYoutubeTimeRange('0:2', '0:45', 60_000_000)).toHaveProperty('error');
		expect(resolveYoutubeTimeRange('0:45', '0:45', 60_000_000)).toHaveProperty('error');
		expect(resolveYoutubeTimeRange('0:50', '0:45', 60_000_000)).toHaveProperty('error');
		expect(resolveYoutubeTimeRange('0:45', '1:01', 60_000_000)).toHaveProperty('error');
		expect(resolveYoutubeTimeRange('23:59:00', '24:00:01', 90_000_000_000)).toHaveProperty('error');
		expect(resolveYoutubeTimeRange('0:10', '', 0)).toHaveProperty('error');
	});

	it('accepts the server ceiling but rejects malformed wire values', () => {
		expect(isYoutubeTimeRange({ startUs: 0, endUs: 86_400_000_000 })).toBe(true);
		for (const invalid of [
			null,
			[],
			{},
			{ startUs: '-1', endUs: 1 },
			{ startUs: -1, endUs: 1 },
			{ startUs: 0, endUs: 1.5 },
			{ startUs: 2, endUs: 1 },
			{ startUs: 1, endUs: 1 },
			{ startUs: 0, endUs: 86_400_000_001 },
			{ startUs: 0, endUs: Infinity },
			{ startUs: 0, endUs: 1, extra: true }
		])
			expect(isYoutubeTimeRange(invalid)).toBe(false);
	});
});
