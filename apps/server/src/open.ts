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

export type RunningMonitor = "dashboard" | "api-only" | null;

/**
 * What answers at `url` when the port is taken: `"dashboard"` if an AI usage
 * monitor serves both its usage JSON (`/api/usage`) and the dashboard page
 * (`/`), `"api-only"` if it runs without a dashboard build, `null` for
 * anything else or no answer within `timeoutMs` (for both requests
 * together). Redirects aren't followed.
 */
export async function runningMonitor(
	url: string,
	timeoutMs = 3000,
): Promise<RunningMonitor> {
	const signal = AbortSignal.timeout(timeoutMs);
	const get = (path: string) =>
		fetch(new URL(path, url), { signal, redirect: "error" });
	try {
		const usage = await get("api/usage");
		if (!usage.ok) return null;
		const body: unknown = await usage.json();
		if (typeof body !== "object" || body === null) return null;
		const { generatedAt, tools } = body as Record<string, unknown>;
		const isMonitor =
			typeof generatedAt === "number" &&
			typeof tools === "object" &&
			tools !== null &&
			"claude" in tools &&
			"codex" in tools;
		if (!isMonitor) return null;
		const page = await get("");
		await page.body?.cancel();
		const html = page.headers.get("content-type")?.startsWith("text/html");
		return page.ok && html === true ? "dashboard" : "api-only";
	} catch {
		return null;
	}
}
