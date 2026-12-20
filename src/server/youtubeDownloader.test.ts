import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import ffmpeg from '@ffmpeg-installer/ffmpeg';
import youtubedl from 'youtube-dl-exec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	buildDownloadOptions,
	buildInfoOptions,
	cleanYtdlpError,
	handleYoutubeDownload,
	handleYoutubeInfo,
	isYoutubeUrl
} from './youtubeDownloader.mjs';

vi.mock('youtube-dl-exec', () => ({ default: vi.fn() }));

const videoUrl = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

function jsonRequest(url: string, body?: unknown) {
	return Object.assign(Readable.from(body === undefined ? [] : [JSON.stringify(body)]), {
		url,
		method: body === undefined ? 'GET' : 'POST'
	});
}

function response() {
	return Object.assign(new EventEmitter(), {
		statusCode: 0,
		setHeader: vi.fn(),
		end: vi.fn()
	});
}

describe('time range API', () => {
	const directories: string[] = [];

	function makeFile(mode: number) {
		const dir = mkdtempSync(join(tmpdir(), 'tfve-ffmpeg-'));
		directories.push(dir);
		const file = join(dir, 'ffmpeg');
		writeFileSync(file, '', { mode });
		return { dir, file };
	}

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		vi.mocked(youtubedl, { partial: true }).mockReset();
		for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	it('advertises range support only for an executable file explicitly configured by the operator', async () => {
		const executable = makeFile(0o755);
		const nonExecutable = makeFile(0o644);
		for (const path of [
			undefined,
			executable.dir,
			executable.file + '.missing',
			nonExecutable.file,
			executable.file
		]) {
			vi.stubEnv('FFMPEG_PATH', path);
			vi.mocked(youtubedl, { partial: true }).mockResolvedValue({
				id: 'jNQXAC9IVRw',
				duration: 60
			});
			const res = response();
			await handleYoutubeInfo(
				jsonRequest('/api/youtube-info?url=' + encodeURIComponent(videoUrl)),
				res
			);
			expect(res.statusCode).toBe(200);
			const body = JSON.parse(res.end.mock.calls[0]![0]);
			if (path === executable.file) expect(body.supportsTimeRange).toBe(true);
			else expect(body).not.toHaveProperty('supportsTimeRange');
		}
	});

	it.each([
		null,
		'0-1',
		{ startUs: 0, endUs: 86_400_000_001 },
		{ startUs: 0, endUs: 1.5 },
		{ startUs: 5, endUs: 5 }
	])('rejects an invalid range before invoking yt-dlp: %j', async (range) => {
		vi.stubEnv('FFMPEG_PATH', makeFile(0o755).file);
		const res = response();
		await handleYoutubeDownload(
			jsonRequest('/api/download-youtube', { url: videoUrl, range }),
			res
		);
		expect(res.statusCode).toBe(400);
		expect(youtubedl).not.toHaveBeenCalled();
	});

	it('rejects a valid range if no executable is configured', async () => {
		vi.stubEnv('FFMPEG_PATH', undefined);
		const res = response();
		await handleYoutubeDownload(
			jsonRequest('/api/download-youtube', { url: videoUrl, range: { startUs: 1, endUs: 2 } }),
			res
		);
		expect(res.statusCode).toBe(400);
		expect(youtubedl).not.toHaveBeenCalled();
	});

	it('uses the configured executable for ranges and permits the end to exceed metadata duration', async () => {
		const { file } = makeFile(0o755);
		vi.stubEnv('FFMPEG_PATH', file);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.mocked(youtubedl, { partial: true })
			.mockResolvedValueOnce({ duration: 20 })
			.mockRejectedValueOnce(new Error('Stop after capturing options'));
		const res = response();
		await handleYoutubeDownload(
			jsonRequest('/api/download-youtube', {
				url: videoUrl,
				range: { startUs: 10_000_000, endUs: 45_000_000 }
			}),
			res
		);
		expect(youtubedl).toHaveBeenCalledTimes(2);
		expect(youtubedl).toHaveBeenLastCalledWith(
			videoUrl,
			expect.objectContaining({
				ffmpegLocation: file,
				downloadSections: '*10.000-45.000',
				forceKeyframesAtCuts: true
			})
		);
	});

	it('uses the bundled executable for full downloads unless a path is configured', async () => {
		const { file } = makeFile(0o755);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		for (const configured of [undefined, file]) {
			vi.stubEnv('FFMPEG_PATH', configured);
			vi.mocked(youtubedl, { partial: true })
				.mockResolvedValueOnce({})
				.mockRejectedValueOnce(new Error('Stop after capturing options'));
			await handleYoutubeDownload(
				jsonRequest('/api/download-youtube', { url: videoUrl }),
				response()
			);
			expect(youtubedl).toHaveBeenLastCalledWith(
				videoUrl,
				expect.objectContaining({
					ffmpegLocation: configured ?? ffmpeg.path
				})
			);
			expect(vi.mocked(youtubedl, { partial: true }).mock.lastCall?.[1]).not.toHaveProperty(
				'downloadSections'
			);
		}
	});
});

describe('youtubeDownloader', () => {
	describe('isYoutubeUrl', () => {
		it('accepts standard youtube watch URLs', () => {
			expect(isYoutubeUrl('https://www.youtube.com/watch?v=jNQXAC9IVRw')).toBe(true);
			expect(isYoutubeUrl('http://youtube.com/watch?v=jNQXAC9IVRw')).toBe(true);
			expect(isYoutubeUrl('https://m.youtube.com/watch?v=jNQXAC9IVRw')).toBe(true);
		});

		it('accepts short youtube youtu.be URLs', () => {
			expect(isYoutubeUrl('https://youtu.be/jNQXAC9IVRw')).toBe(true);
			expect(isYoutubeUrl('http://youtu.be/jNQXAC9IVRw?t=10')).toBe(true);
		});

		it('accepts youtube shorts and embed URLs', () => {
			expect(isYoutubeUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ')).toBe(true);
			expect(isYoutubeUrl('https://www.youtube.com/embed/dQw4w9WgXcQ')).toBe(true);
			expect(isYoutubeUrl('https://www.youtube.com/live/dQw4w9WgXcQ')).toBe(true);
		});

		it('rejects invalid or non-youtube URLs', () => {
			expect(isYoutubeUrl('')).toBe(false);
			expect(isYoutubeUrl('https://instagram.com/p/C-123456')).toBe(false);
			expect(isYoutubeUrl('https://vimeo.com/123456')).toBe(false);
			expect(isYoutubeUrl('https://google.com')).toBe(false);
			expect(isYoutubeUrl('https://youtube.com/about')).toBe(false);
			expect(isYoutubeUrl('not-a-url')).toBe(false);
		});
	});

	describe('player client', () => {
		it('leaves the client choice to yt-dlp (the android client returns no formats)', () => {
			expect(buildInfoOptions('/opt/ffmpeg')).not.toHaveProperty('extractorArgs');
			for (const formatType of ['video', 'video_only', 'audio']) {
				const { options } = buildDownloadOptions(
					formatType,
					'1080',
					'/tmp/x.%(ext)s',
					'/opt/ffmpeg'
				);
				expect(options).not.toHaveProperty('extractorArgs');
			}
		});
	});

	describe('buildInfoOptions', () => {
		it('asks yt-dlp for the video JSON and points it at ffmpeg', () => {
			const options = buildInfoOptions('/opt/ffmpeg');
			expect(options.dumpSingleJson).toBe(true);
			expect(options.ffmpegLocation).toBe('/opt/ffmpeg');
		});

		it('prefers free formats only when asked', () => {
			expect(buildInfoOptions('/opt/ffmpeg').preferFreeFormats).toBeUndefined();
			expect(buildInfoOptions('/opt/ffmpeg', { preferFreeFormats: true }).preferFreeFormats).toBe(
				true
			);
		});
	});

	describe('buildDownloadOptions', () => {
		const out = '/tmp/yt_1.%(ext)s';

		it.each(['video', 'video_only', 'audio'])(
			'makes a single forced section for %s',
			(formatType) => {
				const { options } = buildDownloadOptions(formatType, '360', out, '/opt/ffmpeg', {
					startUs: 30_125_000,
					endUs: 45_000_000
				});
				expect(options.downloadSections).toBe('*30.125-45.000');
				expect(options.forceKeyframesAtCuts).toBe(true);
			}
		);

		it('rounds outward to milliseconds so a positive sub-millisecond interval does not collapse', () => {
			const { options } = buildDownloadOptions('audio', 'best', out, '/opt/ffmpeg', {
				startUs: 30_125_001,
				endUs: 30_125_002
			});
			expect(options.downloadSections).toBe('*30.125-30.126');
		});

		it('rejects a malformed range even if passed directly to the builder', () => {
			expect(() =>
				buildDownloadOptions('audio', 'best', out, '/opt/ffmpeg', { startUs: -1, endUs: 1 })
			).toThrow(RangeError);
		});

		it('keeps ranged video-only downloads silent and uses the advertised MP4 container', () => {
			const { options } = buildDownloadOptions('video_only', '360', out, '/opt/ffmpeg', {
				startUs: 0,
				endUs: 1_000_000
			});
			expect(options.format).toBe('bestvideo[height<=360][ext=mp4]/bestvideo[height<=360]');
			expect(options.remuxVideo).toBe('mp4');
		});

		it('limits video and audio to the requested height, with mp4 merge', () => {
			const plan = buildDownloadOptions('video', '1080', out, '/opt/ffmpeg');
			expect(plan.options.format).toBe(
				'bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/' +
					'bestvideo[height<=1080]+bestaudio/best[height<=1080][ext=mp4]/best[height<=1080]/best'
			);
			expect(plan.options.mergeOutputFormat).toBe('mp4');
			expect(plan.options.output).toBe(out);
			expect(plan.options.ffmpegLocation).toBe('/opt/ffmpeg');
			expect([plan.ext, plan.contentType]).toEqual(['mp4', 'video/mp4']);
		});

		it('does not limit the height for "best"', () => {
			const plan = buildDownloadOptions('video', 'best', out, '/opt/ffmpeg');
			expect(plan.options.format).not.toContain('height');
			expect(plan.options.format).toMatch(/^bestvideo\[ext=mp4\]\+bestaudio\[ext=m4a\]\//);
		});

		it('treats a missing quality like "best"', () => {
			const plan = buildDownloadOptions('video', '', out, '/opt/ffmpeg');
			expect(plan.options.format).not.toContain('height');
		});

		it('downloads video only without audio and without a merge step', () => {
			const plan = buildDownloadOptions('video_only', '720', out, '/opt/ffmpeg');
			expect(plan.options.format).toBe(
				'bestvideo[height<=720][ext=mp4]/bestvideo[height<=720]/best'
			);
			expect(plan.options.mergeOutputFormat).toBeUndefined();
			expect(plan.options.extractAudio).toBeUndefined();
			expect([plan.ext, plan.contentType]).toEqual(['mp4', 'video/mp4']);
		});

		it('extracts audio as mp3 regardless of quality', () => {
			const plan = buildDownloadOptions('audio', '1080', out, '/opt/ffmpeg');
			expect(plan.options.format).toBe('bestaudio/best');
			expect(plan.options.extractAudio).toBe(true);
			expect(plan.options.audioFormat).toBe('mp3');
			expect(plan.options.mergeOutputFormat).toBeUndefined();
			expect([plan.ext, plan.contentType]).toEqual(['mp3', 'audio/mpeg']);
		});
	});

	describe('cleanYtdlpError', () => {
		// What the yt-dlp zipapp prints when the system Python is too old (e.g. macOS 3.9).
		const python39Traceback = [
			'Traceback (most recent call last):',
			'  File "/usr/lib/python3.9/runpy.py", line 197, in _run_module_as_main',
			'    return _run_code(code, main_globals, None,',
			'  File "/usr/lib/python3.9/runpy.py", line 87, in _run_code',
			'    exec(code, run_globals)',
			'  File "/Users/me/node_modules/youtube-dl-exec/bin/yt-dlp/__main__.py", line 10, in <module>',
			'    import yt_dlp',
			'ImportError: You are using an unsupported version of Python. Only Python versions 3.10 and above are supported by yt-dlp',
			''
		].join('\n');

		it('returns the last line of a Python traceback, not the first', () => {
			expect(cleanYtdlpError(python39Traceback)).toBe(
				'ImportError: You are using an unsupported version of Python. Only Python versions 3.10 and above are supported by yt-dlp'
			);
		});

		it('ignores trailing blank lines after the traceback', () => {
			expect(cleanYtdlpError(`${python39Traceback}\n\n  \n`)).toMatch(/^ImportError: /);
		});

		it('drops the "ERROR: [extractor]" prefix and keeps only the first line otherwise', () => {
			const raw =
				'ERROR: [youtube] aqz-KE-bpKQ: Video unavailable. This video is private\nsecond line';
			expect(cleanYtdlpError(raw)).toBe('aqz-KE-bpKQ: Video unavailable. This video is private');
		});

		it('keeps a message that has no prefix and no newline unchanged', () => {
			expect(cleanYtdlpError('Download failed.')).toBe('Download failed.');
		});
	});
});
