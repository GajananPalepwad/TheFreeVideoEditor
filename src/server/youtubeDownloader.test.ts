import { describe, expect, it } from 'vitest';
import {
	buildDownloadOptions,
	buildInfoOptions,
	cleanYtdlpError,
	isYoutubeUrl
} from './youtubeDownloader.mjs';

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
