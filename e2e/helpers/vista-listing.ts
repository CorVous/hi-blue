import { expect } from "@playwright/test";
import { type GridPosition, vistaCells } from "./vista-geometry.js";

const LISTING_BULLET = "- ";

const LISTING_LABEL_SEPARATOR = ": ";

const RELATIVE_DIRECTION_WORDS =
	/\b(ahead|behind|forward|backward|left|right)\b/i;

function lastVistaListing(promptText: string): string {
	const openMarker = "<what_you_see>";
	const start = promptText.lastIndexOf(openMarker);
	if (start === -1) return "";
	const end = promptText.indexOf("</what_you_see>", start);
	if (end === -1) return "";
	return promptText.slice(start + openMarker.length, end);
}

function listingLabels(listing: string): string[] {
	return listing
		.split("\n")
		.filter((line) => line.startsWith(LISTING_BULLET))
		.map((line) => {
			const [label = ""] = line
				.slice(LISTING_BULLET.length)
				.split(LISTING_LABEL_SEPARATOR);
			return label;
		});
}

export function expectListingShowsVistaFrom(
	promptText: string,
	observer: GridPosition,
	wallName: string,
): void {
	const listing = lastVistaListing(promptText);
	const listedLabels = listingLabels(listing);
	const expectedCells = vistaCells(observer).filter((cell) => !cell.isOwnCell);
	const context =
		`the Vista at (${observer.row}, ${observer.col}).\n` +
		`Listing:\n${listing}`;

	expect(
		listedLabels,
		`Expected the 12 non-own cells of ${context}`,
	).toHaveLength(expectedCells.length);
	expect(
		new Set(listedLabels),
		`Expected exactly the cells of ${context}`,
	).toEqual(new Set(expectedCells.map((cell) => cell.label)));
	for (const cell of expectedCells) {
		if (!cell.isWall) continue;
		expect(
			listing,
			`Out-of-bounds cell "${cell.label}" must be listed as a Wall`,
		).toContain(`- ${cell.label}: ${wallName}`);
	}
	expect(
		listing,
		"A Daemon's listing must not phrase anything relative to an orientation",
	).not.toMatch(RELATIVE_DIRECTION_WORDS);
}
