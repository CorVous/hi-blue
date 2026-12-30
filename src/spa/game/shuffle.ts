export function fisherYatesShuffledCopy<T>(
	arr: readonly T[],
	rng: () => number = Math.random,
): T[] {
	const out = [...arr];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(rng() * (i + 1));
		const tmp = out[i] as T;
		out[i] = out[j] as T;
		out[j] = tmp;
	}
	return out;
}

export function drawDistinct<T>(
	rng: () => number,
	pool: readonly T[],
	count: number,
): T[] {
	const shuffled = [...pool];
	for (let i = 0; i < count; i++) {
		const j = i + Math.floor(rng() * (shuffled.length - i));
		const tmp = shuffled[i] as T;
		shuffled[i] = shuffled[j] as T;
		shuffled[j] = tmp;
	}
	return shuffled.slice(0, count);
}

export function pickFrom<T>(rng: () => number, pool: readonly T[]): T {
	const picked = pool[Math.floor(rng() * pool.length)];
	if (picked === undefined) throw new RangeError("pickFrom: nothing to pick");
	return picked;
}

export function drawIntegerInclusive(
	rng: () => number,
	min: number,
	max: number,
): number {
	return min + Math.floor(rng() * (max - min + 1));
}
