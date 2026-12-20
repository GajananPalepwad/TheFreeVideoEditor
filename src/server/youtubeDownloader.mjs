import youtubedl from 'youtube-dl-exec';
import ffmpeg from '@ffmpeg-installer/ffmpeg';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { isYoutubeTimeRange } from '../editor/core/youtubeTimeRange.mjs';

const YOUTUBE_REGEX =
	/^(https?:\/\/)?(www\.|m\.)?(youtube\.com\/(watch\?v=|shorts\/|embed\/|v\/|live\/)|youtu\.be\/)[a-zA-Z0-9_-]{11}/;

function isExecutableFile(filename) {
	if (!filename) return false;
	try {
		if (!fs.statSync(filename).isFile()) return false;
		fs.accessSync(filename, fs.constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

export function isYoutubeUrl(url) {
	if (!url || typeof url !== 'string') return false;
	const trimmed = url.trim();
	return YOUTUBE_REGEX.test(trimmed);
}

function sanitizeFilename(name) {
	if (!name || typeof name !== 'string') return 'youtube_video';
	const singleLine = name.replace(/[\r\n\t]+/g, ' ').trim();
	const safe = singleLine
		.replace(/[/\\?%*:|"<>]/g, '_')
		.replace(/\s+/g, ' ')
		.trim();
	return safe.slice(0, 60) || 'youtube_video';
}

/**
 * Turns raw yt-dlp stderr into the one-line message shown in the Import dialog. A Python traceback
 * (e.g. yt-dlp refusing to start on an old system Python) puts the real reason on its last line,
 * so that line is used instead of the useless "Traceback (most recent call last):" header.
 * @param {string} rawErr
 * @returns {string}
 */
export function cleanYtdlpError(rawErr) {
	if (/^Traceback \(most recent call last\):/m.test(rawErr)) {
		const lines = rawErr.split('\n').filter((line) => line.trim() !== '');
		return lines[lines.length - 1].trim();
	}
	return rawErr.replace(/ERROR:\s*(\[[^\]]+\]\s*)?/i, '').split('\n')[0] || rawErr;
}

/**
 * @typedef {object} YtdlpInfoOptions
 * @property {boolean} dumpSingleJson
 * @property {boolean} noWarnings
 * @property {string} ffmpegLocation
 * @property {boolean} [preferFreeFormats]
 */

/**
 * @typedef {object} YtdlpDownloadOptions
 * @property {string} output
 * @property {string} ffmpegLocation
 * @property {boolean} noWarnings
 * @property {string} [format]
 * @property {boolean} [extractAudio]
 * @property {string} [audioFormat]
 * @property {string} [mergeOutputFormat]
 * @property {string} [remuxVideo]
 * @property {string} [downloadSections]
 * @property {boolean} [forceKeyframesAtCuts]
 */

/**
 * Options for the yt-dlp call that reads a video's metadata (title, available heights).
 * Kept in one place so the info route and the title lookup cannot drift apart.
 * @param {string} ffmpegLocation
 * @param {{ preferFreeFormats?: boolean }} [flags]
 * @returns {YtdlpInfoOptions}
 */
export function buildInfoOptions(ffmpegLocation, { preferFreeFormats = false } = {}) {
	/** @type {YtdlpInfoOptions} */
	const options = {
		dumpSingleJson: true,
		noWarnings: true,
		ffmpegLocation
	};
	if (preferFreeFormats) options.preferFreeFormats = true;
	return options;
}

/**
 * yt-dlp options plus the file extension and content type for one download request.
 * `formatType` is 'video', 'video_only' or 'audio'; `quality` is a maximum height such as
 * '1080', or 'best' (or empty) for no limit.
 * @param {string} formatType
 * @param {string} quality
 * @param {string} output
 * @param {string} ffmpegLocation
 * @param {import('../editor/core/youtubeTimeRange.mjs').YoutubeTimeRange} [range]
 * @returns {{ options: YtdlpDownloadOptions, ext: string, contentType: string }}
 */
export function buildDownloadOptions(formatType, quality, output, ffmpegLocation, range) {
	/** @type {YtdlpDownloadOptions} */
	const options = {
		output,
		ffmpegLocation,
		noWarnings: true
	};
	if (range !== undefined) {
		if (!isYoutubeTimeRange(range)) throw new RangeError('Invalid YouTube time range.');
		// Round outward so a valid sub-millisecond range remains positive at yt-dlp's precision.
		const start = (Math.floor(range.startUs / 1000) / 1000).toFixed(3);
		const end = (Math.ceil(range.endUs / 1000) / 1000).toFixed(3);
		options.downloadSections = `*${start}-${end}`;
		options.forceKeyframesAtCuts = true;
		if (formatType !== 'audio') options.remuxVideo = 'mp4';
	}
	const heightLimit = quality && quality !== 'best' ? `[height<=${quality}]` : '';

	if (formatType === 'audio') {
		options.format = 'bestaudio/best';
		options.extractAudio = true;
		options.audioFormat = 'mp3';
		return { options, ext: 'mp3', contentType: 'audio/mpeg' };
	}
	if (formatType === 'video_only') {
		options.format = `bestvideo${heightLimit}[ext=mp4]/bestvideo${heightLimit}`;
		if (range === undefined) options.format += '/best';
		return { options, ext: 'mp4', contentType: 'video/mp4' };
	}
	// Standard video + audio in the requested quality (or best available)
	options.format = `bestvideo${heightLimit}[ext=mp4]+bestaudio[ext=m4a]/bestvideo${heightLimit}+bestaudio/best${heightLimit}[ext=mp4]/best${heightLimit}/best`;
	options.mergeOutputFormat = 'mp4';
	return { options, ext: 'mp4', contentType: 'video/mp4' };
}

async function parseBody(req) {
	return new Promise((resolve) => {
		let data = '';
		req.on('data', (chunk) => {
			data += chunk;
		});
		req.on('end', () => {
			try {
				resolve(data ? JSON.parse(data) : {});
			} catch {
				resolve({});
			}
		});
		req.on('error', () => resolve({}));
	});
}

export async function handleYoutubeInfo(req, res) {
	try {
		const parsedUrl = new URL(req.url, 'http://localhost');
		let targetUrl = parsedUrl.searchParams.get('url');

		if (!targetUrl && req.method === 'POST') {
			const body = await parseBody(req);
			targetUrl = body.url;
		}

		if (!targetUrl || !isYoutubeUrl(targetUrl)) {
			res.statusCode = 400;
			res.setHeader('Content-Type', 'application/json');
			res.end(JSON.stringify({ error: 'Please enter a valid YouTube URL.' }));
			return;
		}

		const configuredFfmpeg = process.env.FFMPEG_PATH;
		const info = await youtubedl(
			targetUrl,
			buildInfoOptions(configuredFfmpeg || ffmpeg.path, { preferFreeFormats: true })
		);

		const availableHeights = Array.from(
			new Set(
				(info.formats || []).map((f) => f.height).filter((h) => typeof h === 'number' && h > 0)
			)
		).sort((a, b) => b - a);

		res.statusCode = 200;
		res.setHeader('Content-Type', 'application/json');
		res.end(
			JSON.stringify({
				id: info.id,
				title: info.title || 'YouTube Video',
				duration: info.duration || 0,
				thumbnail: info.thumbnail || '',
				uploader: info.uploader || '',
				availableQualities: availableHeights,
				...(isExecutableFile(configuredFfmpeg) ? { supportsTimeRange: true } : {})
			})
		);
	} catch (err) {
		const rawErr = (err && (err.stderr || err.message)) || 'Failed to fetch YouTube video info.';
		console.error('[youtube-info] yt-dlp failed:', rawErr);
		const cleanErr = cleanYtdlpError(rawErr);
		res.statusCode = 400;
		res.setHeader('Content-Type', 'application/json');
		res.end(JSON.stringify({ error: cleanErr }));
	}
}

export async function handleYoutubeDownload(req, res) {
	let tempBase = '';
	try {
		const parsedUrl = new URL(req.url, 'http://localhost');
		let targetUrl = parsedUrl.searchParams.get('url');
		let formatType = parsedUrl.searchParams.get('formatType') || 'video';
		let quality = parsedUrl.searchParams.get('quality') || 'best';
		let range;

		if (req.method === 'POST') {
			const body = await parseBody(req);
			if (body.url) targetUrl = body.url;
			if (body.formatType) formatType = body.formatType;
			if (body.quality) quality = body.quality;
			range = body.range;
		}

		if (!targetUrl || !isYoutubeUrl(targetUrl)) {
			res.statusCode = 400;
			res.setHeader('Content-Type', 'application/json');
			res.end(JSON.stringify({ error: 'Please enter a valid YouTube URL.' }));
			return;
		}

		const configuredFfmpeg = process.env.FFMPEG_PATH;
		if (
			range !== undefined &&
			(!isYoutubeTimeRange(range) || !isExecutableFile(configuredFfmpeg))
		) {
			const error = isYoutubeTimeRange(range)
				? 'Time range downloads require an executable FFMPEG_PATH.'
				: 'Provide a valid time range ending within 24 hours.';
			res.statusCode = 400;
			res.setHeader('Content-Type', 'application/json');
			res.end(JSON.stringify({ error }));
			return;
		}
		const ffmpegLocation = configuredFfmpeg || ffmpeg.path;

		const tempId = `yt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
		tempBase = path.join(os.tmpdir(), tempId);
		const outPattern = `${tempBase}.%(ext)s`;

		// Fetch basic info first for safe title
		let title = 'youtube_video';
		try {
			const info = await youtubedl(targetUrl, buildInfoOptions(ffmpegLocation));
			if (info?.title) {
				title = info.title;
			}
		} catch {
			// fallback title if dumpSingleJson fails
		}

		const {
			options: dlOptions,
			ext,
			contentType
		} = buildDownloadOptions(formatType, quality, outPattern, ffmpegLocation, range);

		await youtubedl(targetUrl, dlOptions);

		// Find the generated file
		const files = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(tempId));
		if (!files.length) {
			throw new Error('Downloaded file could not be found on server.');
		}

		const targetFile = path.join(os.tmpdir(), files[0]);
		const stat = fs.statSync(targetFile);
		const safeTitle = sanitizeFilename(title);
		const asciiFilename =
			safeTitle
				.replace(/[^a-zA-Z0-9_.\- ]/g, ' ')
				.replace(/\s+/g, ' ')
				.trim() || 'youtube_video';
		const encodedTitle = encodeURIComponent(`${safeTitle}.${ext}`);

		res.statusCode = 200;
		res.setHeader('Content-Type', contentType);
		res.setHeader('Content-Length', stat.size);
		res.setHeader(
			'Content-Disposition',
			`attachment; filename="${asciiFilename}.${ext}"; filename*=UTF-8''${encodedTitle}`
		);
		res.setHeader('X-Video-Title', encodeURIComponent(safeTitle));
		res.setHeader('X-File-Type', ext);

		const readStream = fs.createReadStream(targetFile);
		readStream.pipe(res);

		const cleanup = () => {
			for (const f of files) {
				try {
					const p = path.join(os.tmpdir(), f);
					if (fs.existsSync(p)) fs.unlinkSync(p);
				} catch {
					// ignore cleanup error
				}
			}
		};

		res.on('finish', cleanup);
		res.on('close', cleanup);
		readStream.on('error', (err) => {
			cleanup();
			if (!res.headersSent) {
				res.statusCode = 500;
				res.setHeader('Content-Type', 'application/json');
				res.end(JSON.stringify({ error: err.message }));
			}
		});
	} catch (err) {
		if (tempBase) {
			const dir = os.tmpdir();
			const baseName = path.basename(tempBase);
			try {
				const files = fs.readdirSync(dir).filter((f) => f.startsWith(baseName));
				for (const f of files) {
					fs.unlinkSync(path.join(dir, f));
				}
			} catch {
				// ignore cleanup error
			}
		}

		const rawErr = (err && (err.stderr || err.message)) || 'Download failed.';
		console.error('[download-youtube] yt-dlp failed:', rawErr);
		const cleanErr = cleanYtdlpError(rawErr);

		if (!res.headersSent) {
			res.statusCode = 400;
			res.setHeader('Content-Type', 'application/json');
			res.end(JSON.stringify({ error: cleanErr }));
		}
	}
}

export function youtubeDownloadPlugin() {
	const middleware = (req, res, next) => {
		const parsedUrl = new URL(req.url || '/', 'http://localhost');
		const pathname = (parsedUrl.pathname || '').replace(/\/+$/, '');
		if (pathname === '/api/youtube-info') {
			void handleYoutubeInfo(req, res);
		} else if (pathname === '/api/download-youtube') {
			void handleYoutubeDownload(req, res);
		} else {
			next();
		}
	};

	return {
		name: 'vite-plugin-youtube-downloader',
		configureServer(server) {
			return () => {
				if (Array.isArray(server.middlewares?.stack)) {
					server.middlewares.stack.unshift({ route: '', handle: middleware });
				} else {
					server.middlewares.use(middleware);
				}
			};
		},
		configurePreviewServer(server) {
			return () => {
				if (Array.isArray(server.middlewares?.stack)) {
					server.middlewares.stack.unshift({ route: '', handle: middleware });
				} else {
					server.middlewares.use(middleware);
				}
			};
		}
	};
}
