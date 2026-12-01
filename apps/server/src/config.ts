export const DEFAULT_PORT = 4747;

/**
 * The port from `AI_USAGE_MONITOR_PORT`, or `null` if it's not 1024–65535.
 * Lower ports are refused: on port 80 browsers leave the port out of the
 * Host header, which the Host check would then refuse.
 */
export function portFrom(value: string | undefined): number | null {
	if (value === undefined || value === "") return DEFAULT_PORT;
	if (!/^\d{1,5}$/.test(value)) return null;
	const port = Number(value);
	return port >= 1024 && port <= 65535 ? port : null;
}
