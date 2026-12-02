export const DEFAULT_PORT = 4747;

/**
 * Ports from 1024 up that browsers refuse to connect to (the Fetch standard's
 * "bad port" list, https://fetch.spec.whatwg.org/#bad-port). The server could
 * start on them, but the dashboard would fail with ERR_UNSAFE_PORT.
 */
export const BROWSER_BLOCKED_PORTS: ReadonlySet<number> = new Set([
	1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666,
	6667, 6668, 6669, 6679, 6697, 10080,
]);

/**
 * The port from `AI_USAGE_MONITOR_PORT`, or `null` if it's not usable: below
 * 1024 (on port 80 browsers leave the port out of the Host header, which the
 * Host check would then refuse), above 65535, or blocked by browsers.
 */
export function portFrom(value: string | undefined): number | null {
	if (value === undefined || value === "") return DEFAULT_PORT;
	if (!/^\d{1,5}$/.test(value)) return null;
	const port = Number(value);
	if (port < 1024 || port > 65535) return null;
	return BROWSER_BLOCKED_PORTS.has(port) ? null : port;
}

export interface MainArgs {
	/** Open the dashboard in the browser once it runs (`pnpm start`). */
	open: boolean;
}

/** The command-line arguments of `main.js`, or `null` for unknown ones. */
export function argsFrom(argv: readonly string[]): MainArgs | null {
	let open = false;
	for (const arg of argv) {
		if (arg !== "--open") return null;
		open = true;
	}
	return { open };
}
