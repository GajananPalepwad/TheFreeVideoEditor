import { describe, expect, it } from 'vitest';
import { buildDownloadOptions, buildInfoOptions, isYoutubeUrl } from './youtubeDownloader.mjs';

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
});
