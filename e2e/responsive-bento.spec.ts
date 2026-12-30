import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	findDaemonFile,
	getAiHandles,
	goToGame,
	NO_LIMIT_BUT_THE_TEST_TIMEOUT,
	PHONE_VIEWPORT,
	reloadIntoGame,
	requireActiveSessionId,
	SUBPIXEL_TOLERANCE_PX,
	sendMessage,
	transcriptOf,
} from "./helpers";

test.use({ viewport: PHONE_VIEWPORT });

const MAIN_PANEL_GRID_ROW = "1";

const STRIP_CARD_GRID_ROW = "2";

const ONE_LINE_HEIGHT_CEILING_PX = 22;

const BANNER_BLUE_RGB = "rgb(127, 182, 255)";

const OK_GREEN_RGB = "rgb(141, 242, 127)";

async function promoteToMainPanel(page: Page, name: string): Promise<void> {
	await page.locator("#prompt").fill(`*${name} hello`);
	await expect(page.locator(".panel--addressed")).toHaveCount(
		1,
		NO_LIMIT_BUT_THE_TEST_TIMEOUT,
	);
}

async function expectMainPanelAboveStripCards(
	page: Page,
	mainPanelIndex: number,
): Promise<void> {
	const panels = await page.locator("article.ai-panel").evaluateAll((els) =>
		els.map((el) => {
			const { width, height } = el.getBoundingClientRect();
			return { width, height, gridRow: getComputedStyle(el).gridRow };
		}),
	);
	expect(panels).toHaveLength(3);
	for (const [index, panel] of panels.entries()) {
		if (index === mainPanelIndex) {
			expect(panel.gridRow).toBe(MAIN_PANEL_GRID_ROW);
			expect(panel.width).toBeGreaterThan(300);
			expect(panel.height).toBeGreaterThan(200);
		} else {
			expect(panel.gridRow).toBe(STRIP_CARD_GRID_ROW);
			expect(panel.width).toBeGreaterThan(100);
		}
	}
}

async function expectOneAiLineHolding(
	page: Page,
	aiId: string,
	parts: string[],
): Promise<Locator> {
	const aiLine = transcriptOf(page, aiId)
		.locator(".msg-line")
		.filter({ has: page.locator(".msg-prefix") });
	expect(await aiLine.count()).toBe(1);
	const text = await aiLine.textContent();
	for (const part of parts) expect(text).toContain(part);
	return aiLine;
}

test("bento layout: panels have non-zero geometry inside their grid cells", async ({
	page,
}) => {
	const { names } = await goToGame(page);

	await expectMainPanelAboveStripCards(page, 0);

	await promoteToMainPanel(page, names[1]);
	await expect(page.locator("article.ai-panel").nth(1)).toHaveClass(
		/panel--addressed/,
	);
	await expectMainPanelAboveStripCards(page, 1);
});

test("strip-card label: panel-name renders on the TOP edge, not the bottom", async ({
	page,
}) => {
	const { names } = await goToGame(page);

	await promoteToMainPanel(page, names[1]);

	const labels = await page.evaluate(() => {
		const all = Array.from(
			document.querySelectorAll<HTMLElement>("article.ai-panel"),
		);
		return all.map((p) => {
			const top = p.querySelector<HTMLElement>(".brow-top .panel-name");
			const bot = p.querySelector<HTMLElement>(".brow-bot .panel-name");
			return {
				addressed: p.classList.contains("panel--addressed"),
				topVisible: top ? getComputedStyle(top).display !== "none" : false,
				topText: top?.textContent ?? "",
				botVisible: bot ? getComputedStyle(bot).display !== "none" : false,
				botText: bot?.textContent ?? "",
			};
		});
	});

	for (const idx of [0, 2]) {
		const l = labels[idx];
		if (!l) throw new Error(`no label probe for index ${idx}`);
		expect(l.addressed).toBe(false);
		expect(l.topVisible).toBe(true);
		expect(l.topText).toMatch(/^\*\S+$/);
		expect(l.botVisible).toBe(false);
	}

	const main = labels[1];
	if (!main) throw new Error("no main probe");
	expect(main.addressed).toBe(true);
	expect(main.topVisible).toBe(false);
	expect(main.botVisible).toBe(true);
	expect(main.botText).toMatch(/^\*\S+$/);
});

test("strip-card preview: latest line visible + per-line ellipsis", async ({
	page,
}) => {
	const { ids, names } = await goToGame(page);

	await promoteToMainPanel(page, names[1]);

	const stripTranscript = transcriptOf(page, ids[0]);
	await stripTranscript.evaluate((transcript) => {
		transcript.textContent = "";
		const lines = [
			"> *one alpha\n",
			"> *one bravo\n",
			"> *one charlie this message is much longer than the strip card width and would wrap onto a second visual line if nowrap+ellipsis weren't applied\n",
			"> *one delta\n",
			"> *one echo\n",
			"> *one foxtrot\n",
			"> *one golf\n",
			"> *one LATEST_MARKER\n",
		];
		for (const text of lines) {
			const div = document.createElement("div");
			div.className = "msg-line";
			div.textContent = text;
			transcript.appendChild(div);
		}
	});

	const probe = await page.evaluate((aiId) => {
		const panel = document.querySelector<HTMLElement>(
			`.ai-panel[data-ai="${aiId}"]`,
		);
		const scroll = panel?.querySelector<HTMLElement>(".scroll");
		const lines = Array.from(
			panel?.querySelectorAll<HTMLElement>(".msg-line") ?? [],
		);
		const last = lines[lines.length - 1];
		const wide = lines.find((l) => l.textContent?.includes("charlie"));
		const rectOf = (el: Element | undefined | null) => {
			if (!el) return null;
			const { top, bottom, width, height } = el.getBoundingClientRect();
			return { top, bottom, width, height };
		};
		const wideCs = wide ? getComputedStyle(wide) : null;
		return {
			scrollRect: rectOf(scroll),
			lastText: last?.textContent ?? "",
			lastRect: rectOf(last),
			wideRect: rectOf(wide),
			wideWhiteSpace: wideCs?.whiteSpace ?? null,
			wideTextOverflow: wideCs?.textOverflow ?? null,
			wideOverflow: wideCs?.overflow ?? null,
			wideScrollWidth: wide?.scrollWidth ?? 0,
		};
	}, ids[0]);

	expect(probe.lastText).toContain("LATEST_MARKER");
	expect(probe.lastRect).toBeTruthy();
	expect(probe.scrollRect).toBeTruthy();
	if (!probe.lastRect || !probe.scrollRect) throw new Error("no rects");
	expect(probe.lastRect.bottom).toBeLessThanOrEqual(
		probe.scrollRect.bottom + SUBPIXEL_TOLERANCE_PX,
	);
	expect(probe.lastRect.bottom).toBeGreaterThan(probe.scrollRect.top);

	expect(probe.wideWhiteSpace).toBe("nowrap");
	expect(probe.wideTextOverflow).toBe("ellipsis");
	expect(probe.wideOverflow).toBe("hidden");
	if (!probe.wideRect) throw new Error("no wide rect");
	expect(probe.wideRect.height).toBeLessThan(ONE_LINE_HEIGHT_CEILING_PX);
	expect(probe.wideScrollWidth).toBeGreaterThan(probe.wideRect.width);

	const mainWhiteSpace = await transcriptOf(page, ids[1]).evaluate(
		(transcript) => {
			const line = document.createElement("div");
			line.className = "msg-line";
			line.textContent = "main mode line\n";
			transcript.appendChild(line);
			return getComputedStyle(line).whiteSpace;
		},
	);
	expect(mainWhiteSpace).toBe("pre-wrap");
});

test("strip-card preview: restored multi-line AI message stays in one msg-line", async ({
	page,
}) => {
	const { ids, names } = await goToGame(page, {
		sse: ["first line of saved msg\nsecond line\nthird"],
	});
	const aiId = ids[0];

	await sendMessage(page, `*${names[0]} hi`, NO_LIMIT_BUT_THE_TEST_TIMEOUT);
	await expect(transcriptOf(page, aiId)).toContainText("third");
	const sessionId = await requireActiveSessionId(page);
	await expect
		.poll(
			async () =>
				(await findDaemonFile(page, sessionId, aiId))?.conversationLog.length ??
				0,
			{ timeout: 15_000 },
		)
		.toBeGreaterThan(0);

	await reloadIntoGame(page);
	const { names: reloadNames } = await getAiHandles(page);

	await promoteToMainPanel(page, reloadNames[1]);

	const aiLine = await expectOneAiLineHolding(page, aiId, [
		"first line of saved msg",
		"second line",
		"third",
	]);
	const aiLineHeight = await aiLine.evaluate(
		(line) => line.getBoundingClientRect().height,
	);
	expect(aiLineHeight).toBeLessThan(ONE_LINE_HEIGHT_CEILING_PX);
});

test("strip-card preview: streamed AI tokens with embedded \\n stay in one msg-line", async ({
	page,
}) => {
	const { ids, names } = await goToGame(page, {
		sse: ["first line of message\nsecond line\nthird"],
	});

	await sendMessage(page, `*${names[0]} hi`, NO_LIMIT_BUT_THE_TEST_TIMEOUT);
	await expect(transcriptOf(page, ids[0])).toContainText("third");

	await expectOneAiLineHolding(page, ids[0], [
		"first line of message",
		"second line",
		"third",
	]);
});

test("mobile header: HI-BLUE title visible left, cog right; compact topinfo", async ({
	page,
}) => {
	await goToGame(page);

	const probe = await page.evaluate(() => {
		const title = document.querySelector<HTMLElement>(".mobile-title");
		const blueSpan = title?.querySelector<HTMLElement>(".banner-blue");
		const cog = document.querySelector<HTMLElement>("#byok-cog");
		const titleRect = title?.getBoundingClientRect();
		const cogRect = cog?.getBoundingClientRect();
		const titleCs = title ? getComputedStyle(title) : null;
		const blueCs = blueSpan ? getComputedStyle(blueSpan) : null;
		const tMobile = document.querySelector<HTMLElement>("#topinfo-mobile");
		const tLeft = document.querySelector<HTMLElement>("#topinfo-left");
		const tRight = document.querySelector<HTMLElement>("#topinfo-right");
		const tStatus = document.querySelector<HTMLElement>(
			"#topinfo-mobile-status",
		);
		const okSpan = tStatus?.querySelector<HTMLElement>(".ok");
		const okCs = okSpan ? getComputedStyle(okSpan) : null;
		const mobileRect = tMobile?.getBoundingClientRect();
		const statusRect = tStatus?.getBoundingClientRect();
		return {
			titleVisible: titleCs?.display !== "none",
			titleText: title?.textContent ?? "",
			titleX: titleRect?.x ?? -1,
			titleW: titleRect?.width ?? 0,
			cogX: cogRect?.x ?? -1,
			blueColor: blueCs?.color ?? null,
			mobileVisible: tMobile
				? getComputedStyle(tMobile).display !== "none"
				: false,
			mobileText: tMobile?.textContent ?? "",
			mobileRight: mobileRect?.right ?? 0,
			leftHidden: tLeft ? getComputedStyle(tLeft).display === "none" : false,
			rightHidden: tRight ? getComputedStyle(tRight).display === "none" : false,
			statusVisible: tStatus
				? getComputedStyle(tStatus).display !== "none"
				: false,
			statusText: tStatus?.textContent ?? "",
			statusLeft: statusRect?.x ?? 0,
			okColor: okCs?.color ?? null,
		};
	});

	expect(probe.titleVisible).toBe(true);
	expect(probe.titleText).toBe("HI-BLUE");
	expect(probe.titleX).toBeLessThan(probe.cogX);
	expect(probe.titleW).toBeGreaterThan(0);
	expect(probe.blueColor).toBe(BANNER_BLUE_RGB);

	expect(probe.mobileVisible).toBe(true);
	expect(probe.leftHidden).toBe(true);
	expect(probe.rightHidden).toBe(true);
	expect(probe.mobileText).toMatch(/^0x[0-9A-F]{4} · EPC \d{2} · TRN \d+$/);
	expect(probe.mobileText).not.toContain("SESSION");
	expect(probe.mobileText).not.toContain("PHASE");
	expect(probe.mobileText).not.toContain("daemons");

	expect(probe.statusVisible).toBe(true);
	expect(probe.statusText.trim()).toBe("● stable");
	expect(probe.okColor).toBe(OK_GREEN_RGB);
	expect(probe.statusLeft).toBeGreaterThanOrEqual(probe.mobileRight);
});
