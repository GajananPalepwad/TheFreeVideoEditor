import { expect, test, type Page } from '@playwright/test';
import type { EditorStore } from '../../src/editor/state/store';

type EditorWindow = { __TFVE_STORE__: EditorStore };

async function openClip(page: Page, end: number, tool: 'select' | 'ripple' | 'razor') {
	await page.route(
		(url) => url.hostname !== 'localhost',
		(route) => route.abort()
	);
	await page.goto('/editor/');
	await page
		.getByRole('dialog', { name: 'Your Projects' })
		.getByRole('button', { name: 'New project' })
		.click();
	await page
		.getByRole('dialog', { name: 'Create a Project' })
		.getByRole('button', { name: 'Create project' })
		.click();
	await expect(page.getByRole('heading', { name: 'Untitled Project' })).toBeVisible();

	await page
		.locator('input[name="media-files"]')
		.setInputFiles('tests/fixtures/stock-1080p25-noaudio.webm');
	await expect(page.getByRole('option', { name: /stock-1080p25-noaudio/ })).toBeVisible();
	await page.evaluate(
		({ end, tool }) => {
			const state = (window as unknown as EditorWindow).__TFVE_STORE__.getState();
			const project = state.project!;
			const asset = Object.values(project.assets)[0]!;
			const track = project.tracks.find((item) => item.kind === 'video')!;
			state.addAssetToTimeline(asset.id, track.id, 2_000_000);
			const clip = (window as unknown as EditorWindow).__TFVE_STORE__
				.getState()
				.project!.tracks.find((item) => item.id === track.id)!.clips[0]!;
			state.trimClip(clip.id, 'end', end);
			state.setZoom(10);
			state.toggleSnap();
			state.setActiveTimelineTool(tool);
		},
		{ end, tool }
	);
	await expect(page.locator('.timeline-clip')).toHaveCount(1);
}

function readClip(page: Page) {
	return page.evaluate(() => {
		const clip = (window as unknown as EditorWindow).__TFVE_STORE__
			.getState()
			.project!.tracks.find((item) => item.kind === 'video')!.clips[0]!;
		return { start: clip.start, sourceIn: clip.sourceIn, end: clip.start + clip.duration };
	});
}

for (const { name, end, tool } of [
	{ name: 'narrow clip', end: 5_100_000, tool: 'select' },
	{ name: 'minimum-width clip', end: 2_600_000, tool: 'select' },
	{ name: 'narrow clip with the Ripple tool', end: 5_100_000, tool: 'ripple' }
] as const) {
	for (const edge of ['left', 'right'] as const) {
		test(`trims the physical ${edge} edge of a ${name}`, async ({ page }) => {
			await openClip(page, end, tool);
			expect(await readClip(page)).toEqual({ start: 2_000_000, sourceIn: 0, end });
			const box = (await page.locator('.timeline-clip').boundingBox())!;
			const inset = Math.min(12, box.width / 3);
			const x = edge === 'left' ? box.x + inset : box.x + box.width - inset;
			const y = box.y + box.height / 2;
			await page.mouse.move(x, y);
			await page.mouse.down();
			await page.mouse.move(x + (edge === 'left' ? 4 : -4), y, { steps: 8 });
			await page.mouse.up();

			expect(await readClip(page)).toEqual(
				edge === 'left'
					? { start: 2_400_000, sourceIn: 400_000, end }
					: { start: 2_000_000, sourceIn: 0, end: end - 400_000 }
			);
		});
	}
}

test('the Razor tool still splits a narrow clip from its edge region', async ({ page }) => {
	await openClip(page, 5_100_000, 'razor');
	const box = (await page.locator('.timeline-clip').boundingBox())!;
	await page.mouse.click(box.x + 6, box.y + box.height / 2);
	await expect(page.locator('.timeline-clip')).toHaveCount(2);
});
