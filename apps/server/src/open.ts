/**
 * `pnpm start` (`main.js --open`): opens the dashboard in the default browser,
 * or the one already running on the port.
 */
import { type SpawnOptions, spawn } from "node:child_process";
import { get } from "node:http";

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
	try {
		const usage = await getDirect(new URL("api/usage", url), signal, true);
		if (!isOk(usage.status)) return null;
		const body: unknown = JSON.parse(usage.body);
		if (typeof body !== "object" || body === null) return null;
		const { generatedAt, tools } = body as Record<string, unknown>;
		const isMonitor =
			typeof generatedAt === "number" &&
			typeof tools === "object" &&
			tools !== null &&
			"claude" in tools &&
			"codex" in tools;
		if (!isMonitor) return null;
		const page = await getDirect(new URL("", url), signal, false);
		if (REDIRECTS.has(page.status)) return null;
		const html = page.contentType.startsWith("text/html");
		return isOk(page.status) && html ? "dashboard" : "api-only";
	} catch {
		return null;
	}
}

const isOk = (status: number) => status >= 200 && status < 300;

/**
 * Fetch's redirect statuses: what `fetch` with `redirect: "error"` refused
 * (e.g. a `304` isn't one: it's a page that isn't the dashboard).
 */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

interface Answer {
	status: number;
	contentType: string;
	/** Empty unless `readBody` and a 2xx status. */
	body: string;
}

/**
 * One GET straight to `url`, never through a proxy. Not `fetch` nor the
 * default agent: with Node's proxy support on (`NODE_USE_ENV_PROXY`), both send
 * requests for `127.0.0.1` to `HTTP_PROXY`, even with `NO_PROXY=localhost`.
 * `agent: false` uses a fresh agent without proxy settings. Redirects aren't
 * followed. Rejects when the request closes before an answer: e.g. on a
 * `101 Switching Protocols`, Node closes it with no error and no abort.
 */
function getDirect(
	url: URL,
	signal: AbortSignal,
	readBody: boolean,
): Promise<Answer> {
	return new Promise((resolve, reject) => {
		const request = get(url, { agent: false, signal }, (response) => {
			const head = {
				status: response.statusCode ?? 0,
				contentType: response.headers["content-type"] ?? "",
			};
			// Like fetch: a failed status is known from the headers, so its body
			// (maybe slow) isn't waited for.
			if (!readBody || !isOk(head.status)) {
				response.destroy();
				resolve({ ...head, body: "" });
				return;
			}
			let body = "";
			response.setEncoding("utf8");
			response.on("data", (chunk: string) => {
				body += chunk;
			});
			response.on("end", () => resolve({ ...head, body }));
			response.on("close", () => {
				if (!response.complete) reject(new Error(`${url} was cut short`));
			});
			response.on("error", reject);
		});
		request.on("error", reject);
		// After an answer this is a no-op: the promise has already settled.
		request.on("close", () => reject(new Error(`${url} closed unanswered`)));
	});
}
