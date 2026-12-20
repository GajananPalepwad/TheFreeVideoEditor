import { expect, test, type Page, type Route } from '@playwright/test';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { EditorStore } from '../../src/editor/state/store';

const videoUrl = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const fixture = resolve('tests/fixtures/sample.mp4');
// ffprobe reports the last AAC packet at tick 132032 with length 1024 on a 1/44100 time base.
const fixtureDurationUs = Math.round(((132_032 + 1_024) * 1_000_000) / 44_100);

function serveFixture(route: Route) {
	return route.fulfill({
		path: fixture,
		contentType: 'video/mp4',
		headers: {
			'content-disposition': 'attachment; filename="Range fixture.mp4"',
			'content-length': String(statSync(fixture).size)
		}
	});
}

async function openYoutubeImport(page: Page, supportsTimeRange: boolean) {
	await page.route(
		(url) => url.hostname !== 'localhost',
		(route) => route.abort()
	);
	await page.route('**/api/youtube-info?*', (route) =>
		route.fulfill({
			json: {
				id: 'jNQXAC9IVRw',
				title: 'Range fixture',
				duration: 60,
				...(supportsTimeRange ? { supportsTimeRange: true } : {})
			}
		})
	);

	await page.goto('/editor/');
	await page
		.getByRole('dialog', { name: 'Your Projects' })
		.getByRole('button', { name: 'New project' })
		.click();
	const create = page.getByRole('dialog', { name: 'Create a Project' });
	await create.getByRole('textbox', { name: 'Project name' }).fill('YouTube ranges');
	await create.getByRole('button', { name: 'Create project' }).click();
	await page.locator('.media-import-button').click();
	const dialog = page.getByRole('dialog', { name: 'Import Media' });
	await dialog.getByRole('tab', { name: 'YouTube' }).click();
	await dialog.getByLabel('YouTube video URL').fill(videoUrl);
	await expect(dialog.getByText('Range fixture')).toBeVisible();
	return dialog;
}

test.describe('YouTube time range import', () => {
	test('validates endpoints and shows the effective length for either blank field', async ({
		page
	}) => {
		const dialog = await openYoutubeImport(page, true);
		const start = dialog.getByRole('textbox', { name: 'Start time' });
		const end = dialog.getByRole('textbox', { name: 'End time' });
		const download = dialog.getByRole('button', { name: 'Download & Import' });
		const save = dialog.getByRole('button', { name: 'Save to Computer Only' });

		await start.fill('0:30');
		await expect(dialog.getByText('Selected length: 0:30')).toBeVisible();
		await end.fill('1:01');
		await expect(dialog.getByText(/end must be within the video/i)).toBeVisible();
		await expect(download).toBeDisabled();
		await expect(save).toBeDisabled();
		await end.fill('0:45');
		await expect(dialog.getByText('Selected length: 0:15')).toBeVisible();
		await expect(download).toBeEnabled();
		await start.fill('');
		await expect(dialog.getByText('Selected length: 0:45')).toBeVisible();

		await dialog.getByLabel('YouTube video URL').fill('https://youtu.be/aqz-KE-bpKQ');
		await expect(dialog.getByText('Range fixture')).toBeVisible();
		await expect(start).toHaveValue('');
		await expect(end).toHaveValue('');
	});

	test('sends the selected range and imports the returned fixture', async ({ page }) => {
		const dialog = await openYoutubeImport(page, true);
		const { promise: progressVisible, resolve: releaseDownload } = Promise.withResolvers<void>();
		await page.route('**/api/download-youtube', async (route) => {
			await progressVisible;
			await serveFixture(route);
		});

		await dialog.getByRole('textbox', { name: 'Start time' }).fill('0:30');
		await dialog.getByRole('textbox', { name: 'End time' }).fill('0:45');
		await dialog.locator('.import-device-backup-checkbox').uncheck();
		const request = page.waitForRequest('**/api/download-youtube');
		await dialog.getByRole('button', { name: 'Download & Import' }).click();
		try {
			const sent = await request;
			expect(sent.method()).toBe('POST');
			expect(sent.postDataJSON()).toEqual({
				url: videoUrl,
				formatType: 'video',
				quality: 'best',
				range: { startUs: 30_000_000, endUs: 45_000_000 }
			});
			await expect(dialog.getByRole('progressbar')).toBeVisible();
		} finally {
			releaseDownload();
		}
		await expect(
			page.getByRole('listbox', { name: 'Project media' }).getByRole('option')
		).toContainText('Range fixture.mp4');

		await expect(dialog).toBeHidden();
		const clips = await page.evaluate(() => {
			const { project } = (
				window as unknown as { __TFVE_STORE__: EditorStore }
			).__TFVE_STORE__.getState();
			return project?.tracks.flatMap((track) =>
				track.clips.map(({ duration, sourceIn, sourceOut }) => ({ duration, sourceIn, sourceOut }))
			);
		});
		expect(clips).toEqual([
			{ duration: fixtureDurationUs, sourceIn: 0, sourceOut: fixtureDurationUs },
			{ duration: fixtureDurationUs, sourceIn: 0, sourceOut: fixtureDurationUs }
		]);
		const undo = await page.evaluate(() => {
			const store = (window as unknown as { __TFVE_STORE__: EditorStore }).__TFVE_STORE__;
			const undone = store.getState().undo();
			const { project } = store.getState();
			return {
				undone,
				assetCount: Object.keys(project!.assets).length,
				clipCount: project!.tracks.flatMap((track) => track.clips).length
			};
		});
		expect(undo).toEqual({ undone: true, assetCount: 0, clipCount: 0 });
	});

	test('saves a range to disk without adding media or clips in save-only mode', async ({
		page
	}) => {
		const dialog = await openYoutubeImport(page, true);
		await page.route('**/api/download-youtube', serveFixture);
		await dialog.getByRole('textbox', { name: 'End time' }).fill('0:45');
		const request = page.waitForRequest('**/api/download-youtube');
		const download = page.waitForEvent('download');
		await dialog.getByRole('button', { name: 'Save to Computer Only' }).click();
		expect((await request).postDataJSON()).toMatchObject({
			range: { startUs: 0, endUs: 45_000_000 }
		});
		expect((await download).suggestedFilename()).toBe('Range fixture.mp4');
		await expect(dialog).toBeHidden();
		await expect(
			page.getByRole('listbox', { name: 'Project media' }).getByRole('option')
		).toHaveCount(0);
		await expect(page.locator('.timeline-clip')).toHaveCount(0);
	});

	test('hides time range inputs and sends a full download when capability is absent', async ({
		page
	}) => {
		const dialog = await openYoutubeImport(page, false);
		await expect(dialog.getByRole('textbox', { name: 'Start time' })).toHaveCount(0);
		await expect(dialog.getByRole('textbox', { name: 'End time' })).toHaveCount(0);
		await page.route('**/api/download-youtube', (route) =>
			route.fulfill({ status: 400, json: { error: 'Stopped the fixture download.' } })
		);
		const request = page.waitForRequest('**/api/download-youtube');
		await dialog.getByRole('button', { name: 'Download & Import' }).click();
		expect((await request).postDataJSON()).toEqual({
			url: videoUrl,
			formatType: 'video',
			quality: 'best'
		});
		await expect(dialog.getByRole('alert')).toContainText('Stopped the fixture download.');
	});
});
