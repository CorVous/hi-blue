export function countOccurrences(
	keys: Iterable<string>,
): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const key of keys) counts[key] = (counts[key] ?? 0) + 1;
	return counts;
}

export function byDescendingCount(
	counts: Record<string, number>,
): Array<[string, number]> {
	return Object.entries(counts).sort((a, b) => b[1] - a[1]);
}
