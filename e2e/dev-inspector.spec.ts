import { expect, type Page } from "@playwright/test";
import {
	type GridPosition,
	goToGame,
	lockChatWith,
	PHONE_VIEWPORT,
	panelOf,
	positionsEqual,
	reloadWithEditedEngine,
	SUBPIXEL_TOLERANCE_PX,
	testExpectingNoPageErrors as test,
	vistaCells,
} from "./helpers";

const ROOM_ROWS = 5;
const ROOM_COLS = 5;

const ALL_CELLS: string[] = Array.from(
	{ length: ROOM_ROWS * ROOM_COLS },
	(_, i) => `${Math.floor(i / ROOM_COLS)},${i % ROOM_COLS}`,
);

const ROOM_CENTRE: GridPosition = { row: 2, col: 2 };

const FULL_VISTA_CELL_COUNT = 13;

const FOCUS_TINT_ALPHA = "0.25";

const ARROW_OR_CARET_GLYPHS = /[<^>↑↓←→↖↗↘↙]/;

const DIRECTION_OR_MOVEMENT_WORDS =
	/\b(north|south|east|west|ahead|behind|left|right|facing|moved)\b/i;

const DIRECTION_ATTRIBUTE_NAMES = /direction|facing|last-move|compass/;

function expectedHighlight(position: GridPosition): string[] {
	return vistaCells(position)
		.filter((cell) => !cell.isWall)
		.map((cell) => `${cell.position.row},${cell.position.col}`)
		.sort();
}

function parseCell(dataCell: string): GridPosition {
	const [rowStr, colStr] = dataCell.split(",");
	const row = Number(rowStr);
	const col = Number(colStr);
	if (Number.isNaN(row) || Number.isNaN(col)) {
		throw new Error(`e2e: malformed data-cell "${dataCell}"`);
	}
	return { row, col };
}

async function readBoard(page: Page) {
	return page.evaluate(() => {
		const container = document.querySelector<HTMLElement>("#dev-world-map");
		const grid = container?.querySelector<HTMLElement>(".dev-map-grid");
		const cells = Array.from(
			container?.querySelectorAll<HTMLElement>(".dev-map-cell") ?? [],
		);
		return {
			hasContainer: container !== null,
			declaredRows: grid?.getAttribute("data-rows") ?? null,
			declaredCols: grid?.getAttribute("data-cols") ?? null,
			cells: cells.map((cell) => ({
				dataCell: cell.getAttribute("data-cell") ?? "",
				dataKind: cell.getAttribute("data-kind") ?? "",
				dataAi: cell.getAttribute("data-ai"),
				glyph: cell.querySelector(".dev-map-glyph")?.textContent ?? "",
				tooltip: cell.querySelector(".dev-map-tooltip")?.textContent ?? "",
				text: cell.textContent ?? "",
				color: cell.style.color,
				backgroundColor: cell.style.backgroundColor,
				vistaFocus: cell.getAttribute("data-vista-focus"),
				attributeNames: cell.getAttributeNames(),
			})),
			text: container?.textContent ?? "",
		};
	});
}

async function readTintedCells(page: Page) {
	const { cells } = await readBoard(page);
	return cells.filter((cell) => cell.vistaFocus !== null);
}

async function readDaemonCells(
	page: Page,
): Promise<Array<{ aiId: string; dataCell: string; position: GridPosition }>> {
	const { cells } = await readBoard(page);
	return cells.flatMap(({ dataAi, dataCell }) =>
		dataAi === null
			? []
			: [{ aiId: dataAi, dataCell, position: parseCell(dataCell) }],
	);
}

async function highlightedCells(page: Page, aiId: string): Promise<string[]> {
	return (await readTintedCells(page))
		.filter((cell) => cell.vistaFocus === aiId)
		.map((cell) => cell.dataCell)
		.sort();
}

async function activeFocusPanels(page: Page): Promise<string[]> {
	return page.evaluate(() =>
		Array.from(
			document.querySelectorAll<HTMLElement>(
				'[data-field="focus-vista"][data-focus-active="true"]',
			),
		).map(
			(btn) =>
				btn.closest<HTMLElement>(".ai-panel")?.getAttribute("data-ai") ??
				"(unknown)",
		),
	);
}

function focusButton(page: Page, aiId: string) {
	return panelOf(page, aiId).locator('[data-field="focus-vista"]');
}

test.describe("dev inspector world map", () => {
	test("board renders the room-only 5×5 grid with no wall cells", async ({
		page,
	}) => {
		await goToGame(page);

		await expect(page.locator("#dev-world-map")).toBeVisible();

		const board = await readBoard(page);
		expect(board.hasContainer).toBe(true);
		expect(board.declaredRows).toBe(String(ROOM_ROWS));
		expect(board.declaredCols).toBe(String(ROOM_COLS));

		expect(board.cells).toHaveLength(ROOM_ROWS * ROOM_COLS);
		const coordinates = board.cells.map((cell) => cell.dataCell);
		expect(new Set(coordinates).size).toBe(ROOM_ROWS * ROOM_COLS);
		expect(coordinates.sort()).toEqual([...ALL_CELLS].sort());

		expect(board.text).not.toMatch(/wall/i);
		expect(board.text).not.toContain("out of bounds");
		for (const cell of board.cells) {
			expect(cell.dataKind).not.toBe("wall");
		}
	});

	test("board lays out as five rows of five, not a wrapped narrow grid", async ({
		page,
	}) => {
		await goToGame(page);
		await expect(page.locator("#dev-world-map")).toBeVisible();

		const layout = await page.evaluate(() => {
			const container = document.querySelector<HTMLElement>("#dev-world-map");
			const cells = Array.from(
				container?.querySelectorAll<HTMLElement>(".dev-map-cell") ?? [],
			);
			const rows = new Map<number, Set<number>>();
			const columns = new Map<number, Set<number>>();
			for (const cell of cells) {
				const [rowStr, colStr] = (cell.getAttribute("data-cell") ?? "").split(
					",",
				);
				const rect = cell.getBoundingClientRect();
				const top = Math.round(rect.top);
				const left = Math.round(rect.left);
				if (!rows.has(top)) rows.set(top, new Set());
				if (!columns.has(left)) columns.set(left, new Set());
				rows.get(top)?.add(Number(rowStr));
				columns.get(left)?.add(Number(colStr));
			}
			return {
				distinctTops: rows.size,
				distinctLefts: columns.size,
				rowLabelCounts: [...rows.values()].map((labels) => labels.size),
				columnLabelCounts: [...columns.values()].map((labels) => labels.size),
			};
		});

		expect(layout.distinctTops).toBe(ROOM_ROWS);
		expect(layout.distinctLefts).toBe(ROOM_COLS);
		expect(layout.rowLabelCounts).toEqual([1, 1, 1, 1, 1]);
		expect(layout.columnLabelCounts).toEqual([1, 1, 1, 1, 1]);
	});

	test("daemon markers carry identity only — no direction or movement marker", async ({
		page,
	}) => {
		await goToGame(page);

		const board = await readBoard(page);
		const daemonCells = board.cells.filter((cell) => cell.dataAi !== null);
		expect(daemonCells).toHaveLength(3);

		const colors = new Set(daemonCells.map((cell) => cell.color));

		for (const cell of daemonCells) {
			expect(cell.glyph).toBe("@ ");

			const tooltipShape = /^\*([a-z0-9]+) — holds: (.+)$/.exec(cell.tooltip);
			expect(tooltipShape).not.toBeNull();
			expect(cell.tooltip).toMatch(/(\(\S+\)|nothing)$/);

			expect(cell.text).toBe(`@ ${cell.tooltip}`);

			expect(cell.color).not.toBe("");
			expect(cell.color).toMatch(/^rgb/);

			const tooltipWithoutHandle = tooltipShape?.[2] ?? cell.tooltip;
			expect(cell.glyph).not.toMatch(ARROW_OR_CARET_GLYPHS);
			expect(tooltipWithoutHandle).not.toMatch(ARROW_OR_CARET_GLYPHS);
			expect(tooltipWithoutHandle).not.toMatch(DIRECTION_OR_MOVEMENT_WORDS);
			for (const attr of cell.attributeNames) {
				expect(attr).not.toMatch(DIRECTION_ATTRIBUTE_NAMES);
			}
		}
		expect(colors.size).toBe(3);
	});

	test("focus highlights the in-bounds Vista, leaving the marker intact", async ({
		page,
	}) => {
		await goToGame(page);

		const [daemon] = await readDaemonCells(page);
		if (daemon === undefined) throw new Error("e2e: no Daemon cell rendered");
		const { aiId, position, dataCell } = daemon;

		await focusButton(page, aiId).click();
		await expect(page.locator('[data-field="focus-vista"]')).toHaveCount(3);
		await expect(focusButton(page, aiId)).toHaveAttribute(
			"data-focus-active",
			"true",
		);

		const highlighted = await highlightedCells(page, aiId);
		const expected = expectedHighlight(position);
		expect(highlighted).toEqual(expected);
		expect(highlighted).toContain(dataCell);

		const { cells } = await readBoard(page);
		const tinted = cells.filter((cell) => cell.vistaFocus !== null);
		expect(tinted).toHaveLength(expected.length);
		for (const cell of tinted) {
			expect(cell.vistaFocus).toBe(aiId);
			expect(cell.backgroundColor).not.toBe("");
			expect(cell.backgroundColor).toContain(FOCUS_TINT_ALPHA);
		}

		const marker = cells.find((cell) => cell.dataAi === aiId);
		expect(marker?.dataAi).toBe(aiId);
		expect(marker?.glyph).toBe("@ ");
		expect(marker?.tooltip).toMatch(/^\*[A-Za-z0-9]+ — holds: .+$/);
		expect(marker?.color).toMatch(/^rgb/);
	});

	test("switching focus moves the tint; repeat-click and Escape both clear it", async ({
		page,
	}) => {
		await goToGame(page);

		const [first, second] = await readDaemonCells(page);
		if (first === undefined || second === undefined) {
			throw new Error("e2e: need two Daemon cells to switch focus");
		}

		await focusButton(page, first.aiId).click();
		expect(await activeFocusPanels(page)).toEqual([first.aiId]);
		expect((await highlightedCells(page, first.aiId)).length).toBeGreaterThan(
			0,
		);

		await focusButton(page, second.aiId).click();
		expect(await activeFocusPanels(page)).toEqual([second.aiId]);
		expect(await highlightedCells(page, first.aiId)).toEqual([]);
		expect(await highlightedCells(page, second.aiId)).toEqual(
			expectedHighlight(second.position),
		);
		expect(await highlightedCells(page, first.aiId)).toHaveLength(0);

		await focusButton(page, second.aiId).click();
		expect(await activeFocusPanels(page)).toEqual([]);
		expect(await highlightedCells(page, second.aiId)).toEqual([]);
		expect(await readTintedCells(page)).toEqual([]);

		await focusButton(page, first.aiId).click();
		expect(await activeFocusPanels(page)).toEqual([first.aiId]);
		await page.locator("#composer").click();
		await page.keyboard.press("Escape");
		await expect
			.poll(() => activeFocusPanels(page), { timeout: 5_000 })
			.toEqual([]);
		expect(await highlightedCells(page, first.aiId)).toEqual([]);
	});

	test("boundary Daemons highlight fewer cells than a centred one, all in room", async ({
		page,
	}) => {
		await goToGame(page);

		const daemons = await readDaemonCells(page);
		expect(daemons.length).toBeGreaterThan(0);

		const counts = new Map<string, number>();
		for (const { aiId, position } of daemons) {
			await focusButton(page, aiId).click();
			const highlighted = await highlightedCells(page, aiId);
			expect(highlighted).toEqual(expectedHighlight(position));
			counts.set(aiId, highlighted.length);

			for (const dataCell of highlighted) {
				const { row, col } = parseCell(dataCell);
				expect(row).toBeGreaterThanOrEqual(0);
				expect(row).toBeLessThanOrEqual(ROOM_ROWS - 1);
				expect(col).toBeGreaterThanOrEqual(0);
				expect(col).toBeLessThanOrEqual(ROOM_COLS - 1);
			}
			await focusButton(page, aiId).click();
		}

		const centreCount = expectedHighlight(ROOM_CENTRE).length;
		expect(centreCount).toBe(FULL_VISTA_CELL_COUNT);

		const isEdge = ({ row, col }: GridPosition): boolean =>
			row === 0 || row === ROOM_ROWS - 1 || col === 0 || col === ROOM_COLS - 1;
		for (const { aiId, position } of daemons) {
			if (!isEdge(position)) continue;
			const count = counts.get(aiId) ?? 0;
			expect(expectedHighlight(position).length).toBeLessThan(centreCount);
			expect(count).toBeLessThan(centreCount);
			expect(count).toBeGreaterThan(0);
		}

		const expectFullVistaOnlyAtCentre = (position: GridPosition): void => {
			const size = expectedHighlight(position).length;
			if (positionsEqual(position, ROOM_CENTRE)) {
				expect(size).toBe(centreCount);
			} else {
				expect(size).toBeLessThan(centreCount);
			}
		};

		for (const position of ALL_CELLS.map(parseCell)) {
			const size = expectedHighlight(position).length;
			expect(size).toBeGreaterThan(0);
			expect(size).toBeLessThanOrEqual(centreCount);
			expectFullVistaOnlyAtCentre(position);
		}

		for (const { aiId, position } of daemons) {
			expect(counts.get(aiId)).toBe(expectedHighlight(position).length);
			expectFullVistaOnlyAtCentre(position);
		}
	});
});

async function readGridFit(page: Page) {
	return page.evaluate(() => {
		const container = document.querySelector<HTMLElement>("#dev-world-map");
		const grid = container?.querySelector<HTMLElement>(".dev-map-grid");
		if (!container || !grid) throw new Error("dev world map not rendered");
		const gridRect = grid.getBoundingClientRect();
		const containerRect = container.getBoundingClientRect();
		return {
			cellCount: container.querySelectorAll(".dev-map-cell").length,
			gridWidth: gridRect.width,
			gridLeft: gridRect.left,
			gridRight: gridRect.right,
			containerLeft: containerRect.left,
			containerRight: containerRect.right,
			containerScrollWidth: container.scrollWidth,
			containerClientWidth: container.clientWidth,
			bodyClientWidth: document.body.clientWidth,
			viewportWidth: window.innerWidth,
		};
	});
}

function expectWholeGridInsideContainer(
	fit: Awaited<ReturnType<typeof readGridFit>>,
): void {
	expect(fit.cellCount).toBe(ROOM_ROWS * ROOM_COLS);
	expect(fit.gridRight).toBeLessThanOrEqual(
		fit.containerRight + SUBPIXEL_TOLERANCE_PX,
	);
	expect(fit.gridLeft).toBeGreaterThanOrEqual(
		fit.containerLeft - SUBPIXEL_TOLERANCE_PX,
	);
	expect(fit.containerScrollWidth).toBeLessThanOrEqual(
		fit.containerClientWidth + SUBPIXEL_TOLERANCE_PX,
	);
}

test.describe("dev inspector at 375×667", () => {
	test.use({ viewport: PHONE_VIEWPORT });

	test("narrow viewport keeps the board rendered without horizontal overflow", async ({
		page,
	}) => {
		await goToGame(page);

		await expect(page.locator("#dev-world-map")).toBeAttached();
		await expect(page.locator("#banner-row")).toBeHidden();
		await expect(page.locator("#dev-world-map")).toHaveClass(/dev-map/);

		const fit = await readGridFit(page);
		expect(fit.viewportWidth).toBe(375);
		expect(fit.gridWidth).toBeLessThanOrEqual(
			fit.bodyClientWidth + SUBPIXEL_TOLERANCE_PX,
		);
		expectWholeGridInsideContainer(fit);
	});

	test("board renders and the grid does not overflow when the media query is lifted", async ({
		page,
	}) => {
		await goToGame(page);
		await expect(page.locator("#dev-world-map")).toBeAttached();

		await page.locator("#banner-row").evaluate((row) => {
			row.style.display = "block";
		});
		await expect(page.locator("#dev-world-map")).toBeVisible();

		const fit = await readGridFit(page);
		expect(fit.gridWidth).toBeGreaterThan(0);
		expectWholeGridInsideContainer(fit);
	});
});

test.describe("dev inspector daemon footer", () => {
	test("a restored session fills the footer chips before any round runs", async ({
		page,
	}) => {
		const { ids } = await goToGame(page);
		const target = ids[0];

		await reloadWithEditedEngine(page, (sealed) =>
			lockChatWith(sealed, target),
		);

		await expect(
			panelOf(page, target).locator('[data-field="complication-chips"]'),
		).toHaveText("[chat-lock]");
	});
});
