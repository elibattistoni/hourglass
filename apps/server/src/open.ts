/**
 * `pnpm start` (`main.js --open`): opens the dashboard in the default browser,
 * or the one already running on the port.
 */
import { type SpawnOptions, spawn } from "node:child_process";

export interface Command {
	command: string;
	args: string[];
}

/** The system command that opens a URL in the default browser. */
export function browserCommand(
	platform: NodeJS.Platform,
	url: string,
): Command {
	if (platform === "darwin") return { command: "open", args: [url] };
	// `start` takes the first quoted argument as a window title: pass an empty one.
	if (platform === "win32") {
		return { command: "cmd", args: ["/c", "start", "", url] };
	}
	return { command: "xdg-open", args: [url] };
}

type Spawn = (
	command: string,
	args: string[],
	options: SpawnOptions,
) => Pick<ReturnType<typeof spawn>, "once">;

/**
 * Opens `url` in the default browser. Resolves `true` once the opener exits
 * successfully, `false` if it's missing or fails (e.g. no browser on a
 * server). No shell on macOS and Linux: the URL is passed as an argument.
 *
 * Some `xdg-open` setups stay running as long as the browser they started,
 * so after `graceMs` without an exit the browser counts as opened and this
 * stops waiting. The child isn't unref'd: until then it keeps the process
 * alive; when the dashboard is already running nothing else does, and Node
 * would exit (code 13) before the opener finishes.
 */
export function openInBrowser(
	url: string,
	platform: NodeJS.Platform = process.platform,
	run: Spawn = spawn,
	graceMs = 3000,
): Promise<boolean> {
	const { command, args } = browserCommand(platform, url);
	return new Promise((resolve) => {
		const child = run(command, args, { stdio: "ignore", detached: true });
		const done = (opened: boolean) => {
			clearTimeout(timer);
			resolve(opened);
		};
		const timer = setTimeout(() => done(true), graceMs);
		child.once("error", () => done(false));
		child.once("exit", (code) => done(code === 0));
	});
}

/**
 * Whether an AI usage monitor server answers at `url` (e.g. one started
 * earlier, when the port is taken): its `/api/usage` returns the usage JSON.
 * Something else on the port, or no answer within `timeoutMs`, is `false`.
 */
export async function isUsageMonitor(
	url: string,
	timeoutMs = 3000,
): Promise<boolean> {
	try {
		const response = await fetch(new URL("api/usage", url), {
			signal: AbortSignal.timeout(timeoutMs),
			redirect: "error",
		});
		if (!response.ok) return false;
		const body: unknown = await response.json();
		if (typeof body !== "object" || body === null) return false;
		const { generatedAt, tools } = body as Record<string, unknown>;
		return (
			typeof generatedAt === "number" &&
			typeof tools === "object" &&
			tools !== null &&
			"claude" in tools &&
			"codex" in tools
		);
	} catch {
		return false;
	}
}
