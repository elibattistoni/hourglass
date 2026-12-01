export const DEFAULT_PORT = 4747;

/** The port from `AI_USAGE_MONITOR_PORT`, or `null` if it's not a valid port. */
export function portFrom(value: string | undefined): number | null {
	if (value === undefined || value === "") return DEFAULT_PORT;
	if (!/^\d{1,5}$/.test(value)) return null;
	const port = Number(value);
	return port >= 1 && port <= 65535 ? port : null;
}
