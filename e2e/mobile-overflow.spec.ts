import { expect, type Page } from "@playwright/test";
import {
	goToGame,
	PHONE_VIEWPORT,
	SUBPIXEL_TOLERANCE_PX,
	testExpectingNoPageErrors as test,
} from "./helpers";

const MOBILE_WIDTHS = [320, 360, 375, 390, 414] as const;

const STAGE_TRACK_AT_375PX_MINUS_12PX_GUTTERS = "351px";

async function forceWideDevStripContent(page: Page): Promise<void> {
	await page.evaluate(() => {
		const set = (field: string, text: string) => {
			const el = document.querySelector<HTMLElement>(`[data-field="${field}"]`);
			if (el) el.textContent = text;
		};
		set(
			"setting",
			"an abandoned municipal library overflowing with waterlogged books",
		);
		set("weather", "A fine, gritty dust hangs suspended in the air.");
		set("time-of-day", "an overcast, starless night");
	});
}

async function overflowProbe(page: Page) {
	return page.evaluate(() => {
		const stage = document.querySelector<HTMLElement>("#stage");
		const strip = document.querySelector<HTMLElement>("#dev-game-strip");
		const stripLine = document.querySelector<HTMLElement>(".dev-strip-line");
		return {
			bodyScrollWidth: document.body.scrollWidth,
			docScrollWidth: document.documentElement.scrollWidth,
			innerWidth: window.innerWidth,
			stageGridColumns: stage
				? getComputedStyle(stage).gridTemplateColumns
				: null,
			stageScrollWidth: stage?.scrollWidth ?? 0,
			stageClientWidth: stage?.clientWidth ?? 0,
			stripScrollWidth: strip?.scrollWidth ?? 0,
			stripClientWidth: strip?.clientWidth ?? 0,
			firstStripLineFlexWrap: stripLine
				? getComputedStyle(stripLine).flexWrap
				: null,
		};
	});
}

type OverflowProbe = Awaited<ReturnType<typeof overflowProbe>>;

function expectPageFitsViewport(probe: OverflowProbe): void {
	expect(
		probe.bodyScrollWidth,
		`body.scrollWidth at ${probe.innerWidth}px`,
	).toBeLessThanOrEqual(probe.innerWidth + SUBPIXEL_TOLERANCE_PX);
	expect(
		probe.docScrollWidth,
		`documentElement.scrollWidth at ${probe.innerWidth}px`,
	).toBeLessThanOrEqual(probe.innerWidth + SUBPIXEL_TOLERANCE_PX);
}

function expectDevStripFits(probe: OverflowProbe): void {
	expect(probe.stripScrollWidth).toBeLessThanOrEqual(
		probe.stripClientWidth + SUBPIXEL_TOLERANCE_PX,
	);
}

test.describe("mobile shell overflow (#554)", () => {
	test.use({ viewport: PHONE_VIEWPORT });

	test("the booted shell does not overflow at 375px", async ({ page }) => {
		await goToGame(page);
		const probe = await overflowProbe(page);

		expect(probe.innerWidth).toBe(375);
		expectPageFitsViewport(probe);
		expect(probe.stageScrollWidth).toBeLessThanOrEqual(
			probe.stageClientWidth + SUBPIXEL_TOLERANCE_PX,
		);
		expectDevStripFits(probe);
	});

	test("a wide dev-strip row cannot blow out the stage track", async ({
		page,
	}) => {
		await goToGame(page);

		await expect(page.locator(".dev-strip-line").first()).toBeAttached();

		expect((await overflowProbe(page)).firstStripLineFlexWrap).toBe("wrap");

		await forceWideDevStripContent(page);

		const probe = await overflowProbe(page);
		expect(probe.innerWidth).toBe(375);
		expectPageFitsViewport(probe);
		expect(probe.stageGridColumns).toBe(
			STAGE_TRACK_AT_375PX_MINUS_12PX_GUTTERS,
		);
		expectDevStripFits(probe);
	});

	test("no horizontal overflow at any supported mobile width", async ({
		page,
	}) => {
		await goToGame(page);

		for (const width of MOBILE_WIDTHS) {
			await page.setViewportSize({ width, height: 800 });
			await forceWideDevStripContent(page);
			expectPageFitsViewport(await overflowProbe(page));
		}
	});
});
