/** Small checks shared by the parsers, which treat every input as untrusted. */

export type Json = Record<string, unknown>;

export function isObject(value: unknown): value is Json {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

export function trimSlash(path: string): string {
	return path.length > 1 ? path.replace(/\/+$/, "") : path;
}
