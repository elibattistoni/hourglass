/** Small checks shared by the parsers, which treat every input as untrusted. */

export type Json = Record<string, unknown>;

export function isObject(value: unknown): value is Json {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

/** The largest Unix time in seconds a JavaScript `Date` can hold (±100 million days). */
export const MAX_TIMESTAMP_SECONDS = 8.64e12;

/**
 * A Unix time in seconds that a `Date` can represent. Anything else (e.g.
 * `1e20`) would display as "NaN" and, when far in the past, count as a reset.
 */
export function isTimestamp(value: unknown): value is number {
	return isFiniteNumber(value) && Math.abs(value) <= MAX_TIMESTAMP_SECONDS;
}

export function trimSlash(path: string): string {
	return path.length > 1 ? path.replace(/\/+$/, "") : path;
}
