const US_PER_SECOND = 1_000_000;
const MAX_END_US = 24 * 60 * 60 * US_PER_SECOND;

/**
 * A bounded interval in source-media microseconds, shared by the dialog and the local API.
 * @typedef {{ startUs: number, endUs: number }} YoutubeTimeRange
 */

/**
 * Parse a minutes-and-seconds or hours-and-minutes-and-seconds timestamp without rounding.
 * @param {string} input
 * @returns {number | null}
 */
export function parseYoutubeTimestamp(input) {
	const match = /^(?:(\d+):)?(\d+):([0-5]\d)$/.exec(input.trim());
	if (!match) return null;
	const [, hours, minutes, seconds] = match;
	if (hours !== undefined && !/^[0-5]\d$/.test(minutes)) return null;
	const time = ((Number(hours ?? 0) * 60 + Number(minutes)) * 60 + Number(seconds)) * US_PER_SECOND;
	return Number.isSafeInteger(time) ? time : null;
}

/**
 * Verify that an untrusted range is safe to serialize as a single bounded downloader argument.
 * @param {unknown} range
 * @returns {range is YoutubeTimeRange}
 */
export function isYoutubeTimeRange(range) {
	if (!range || typeof range !== 'object' || Object.keys(range).length !== 2) return false;
	if (!('startUs' in range) || !('endUs' in range)) return false;
	const { startUs, endUs } = range;
	return (
		typeof startUs === 'number' &&
		typeof endUs === 'number' &&
		Number.isSafeInteger(startUs) &&
		Number.isSafeInteger(endUs) &&
		startUs >= 0 &&
		startUs < endUs &&
		endUs <= MAX_END_US
	);
}

/**
 * Resolve optional UI fields against the source metadata so the request always has both bounds.
 * @param {string} start
 * @param {string} end
 * @param {number} durationUs
 * @returns {{range?: YoutubeTimeRange, error?: string}}
 */
export function resolveYoutubeTimeRange(start, end, durationUs) {
	if (!start.trim() && !end.trim()) return {};
	const startUs = start.trim() ? parseYoutubeTimestamp(start) : 0;
	const endUs = end.trim() ? parseYoutubeTimestamp(end) : durationUs;
	if (startUs === null || endUs === null) return { error: 'Use mm:ss or hh:mm:ss.' };
	if (!Number.isSafeInteger(durationUs) || durationUs <= 0) {
		return { error: 'The video duration is unavailable.' };
	}
	const range = { startUs, endUs };
	if (!isYoutubeTimeRange(range) || endUs > durationUs) {
		return {
			error:
				'The start must be before the end, and the end must be within the video and at most 24 hours.'
		};
	}
	return { range };
}
