export function asRecord(value: unknown): Record<string, unknown> | null {
	return value != null && typeof value === "object"
		? (value as Record<string, unknown>)
		: null;
}

export function stringOr<T>(value: unknown, fallback: T): string | T {
	return typeof value === "string" ? value : fallback;
}

export function numberOr<T>(value: unknown, fallback: T): number | T {
	return typeof value === "number" ? value : fallback;
}
