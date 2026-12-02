import {
	createServer,
	type IncomingHttpHeaders,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { EventHub } from "./events.js";
import { serialRunner } from "./serial.js";
import { serveStatic } from "./static.js";
import { shareInFlight, type UsagePayload } from "./usage.js";
import { type WatchTarget, watchSources } from "./watch.js";

/** Only this address: the server is never reachable from other computers. */
export const HOST = "127.0.0.1";

export interface ServerOptions {
	/** `0` picks a free port (tests). */
	port: number;
	/** Reads the sources again; called for every response and update. */
	readUsage: () => Promise<UsagePayload>;
	/** Folder with the built UI, or `null` to serve only the API. */
	webRoot: string | null;
	/** Folders whose changes trigger a live update. */
	watchTargets: readonly WatchTarget[];
	/**
	 * Also re-read and push this often, because states change with time alone
	 * (stale after an hour, reset at the reset time), and to pick up folders
	 * created after start. Default 30 s.
	 */
	refreshIntervalMs?: number;
	/** Wait this long after a file change before reading. Default 250 ms. */
	debounceMs?: number;
	/** Most event streams open at once. Default 16. */
	maxEventClients?: number;
	/** Where errors are reported. Default: stderr. */
	log?: (message: string) => void;
}

export interface RunningServer {
	/** The address the server is bound to, as the OS reports it. */
	address: string;
	port: number;
	url: string;
	close(): Promise<void>;
}

/**
 * Sent with every response. The CSP lets the page load only its own files and
 * call only this server; the rest stops other sites from framing the page or
 * reading the responses.
 */
const SECURITY_HEADERS: Readonly<Record<string, string>> = {
	"Content-Security-Policy":
		"default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
	"Cross-Origin-Opener-Policy": "same-origin",
	"Cross-Origin-Resource-Policy": "same-origin",
};

/**
 * DNS-rebinding protection: a malicious site can point its own domain at
 * 127.0.0.1, but the browser then still sends that domain as `Host`. Only the
 * names this server is really reached by are accepted.
 */
export function isAllowedHost(host: string | undefined, port: number): boolean {
	if (host === undefined) return false;
	const value = host.toLowerCase();
	return value === `${HOST}:${port}` || value === `localhost:${port}`;
}

/**
 * Refuses requests that another website's page makes to this server. The Host
 * check alone doesn't stop them: a page on any site can send a request to
 * `http://127.0.0.1:<port>/`, and while it can't read the answer, the server
 * would still do the work. Browsers say where a request comes from in
 * `Sec-Fetch-Site` (`same-origin` for the dashboard itself, `none` for a typed
 * URL) and, for most cross-site requests, in `Origin`. Tools like curl send
 * neither, so they are allowed.
 */
export function isSameOriginRequest(
	headers: IncomingHttpHeaders,
	port: number,
): boolean {
	const site = headers["sec-fetch-site"];
	if (site !== undefined && site !== "same-origin" && site !== "none") {
		return false;
	}
	const origin = headers.origin?.toLowerCase();
	return (
		origin === undefined ||
		origin === `http://${HOST}:${port}` ||
		origin === `http://localhost:${port}`
	);
}

function sendText(
	res: ServerResponse,
	status: number,
	text: string,
	extra: Record<string, string> = {},
): void {
	res.writeHead(status, {
		...SECURITY_HEADERS,
		...extra,
		"Content-Type": "text/plain; charset=utf-8",
	});
	res.end(`${text}\n`);
}

export async function startServer(
	options: ServerOptions,
): Promise<RunningServer> {
	const log =
		options.log ?? ((message) => process.stderr.write(`${message}\n`));
	const events = new EventHub(options.maxEventClients ?? 16);
	const readShared = shareInFlight(options.readUsage);

	// Requests and pushes still running: `close` waits for them, so nothing
	// reads the logs or writes to the log after it resolves.
	const running = new Set<Promise<unknown>>();
	const track = (work: Promise<unknown>) => {
		running.add(work);
		void work.finally(() => running.delete(work));
	};

	// Pushes run one at a time and never reuse a read that started before
	// the change that triggered them; a change during a push queues one more.
	const runPush = serialRunner(
		async () => {
			if (events.size > 0) events.send("usage", await options.readUsage());
		},
		(error) => log(`Reading usage failed: ${String(error)}`),
	);
	const push = () => track(runPush());

	let port = options.port;

	const handle = async (req: IncomingMessage, res: ServerResponse) => {
		if (!isAllowedHost(req.headers.host, port)) {
			return sendText(res, 403, "Forbidden host");
		}
		if (!isSameOriginRequest(req.headers, port)) {
			return sendText(res, 403, "Cross-site request refused");
		}
		const target = req.url ?? "";
		// Only paths: an absolute URL (`GET http://other/ HTTP/1.1`) is refused.
		if (!target.startsWith("/")) return sendText(res, 400, "Bad request");
		const { pathname } = new URL(target, `http://${HOST}:${port}`);

		if (req.method !== "GET" && req.method !== "HEAD") {
			return sendText(res, 405, "Method not allowed", { Allow: "GET, HEAD" });
		}
		const headOnly = req.method === "HEAD";

		if (pathname === "/api/usage") {
			let body: string;
			try {
				body = JSON.stringify(await readShared());
			} catch (error) {
				log(`Reading usage failed: ${String(error)}`);
				return sendText(res, 500, "Reading usage failed");
			}
			res.writeHead(200, {
				...SECURITY_HEADERS,
				"Content-Type": "application/json; charset=utf-8",
				"Content-Length": String(Buffer.byteLength(body)),
				"Cache-Control": "no-store",
			});
			res.end(headOnly ? undefined : body);
			return;
		}
		if (pathname === "/api/events") {
			if (headOnly) {
				return sendText(res, 405, "Method not allowed", { Allow: "GET" });
			}
			// The first message goes out through the normal push, so it can't
			// arrive after (and overwrite) a newer update.
			if (events.add(res, SECURITY_HEADERS)) void push();
			return;
		}
		if (pathname.startsWith("/api/")) return sendText(res, 404, "Not found");

		if (options.webRoot === null) {
			return sendText(
				res,
				404,
				"The dashboard isn't built yet. The data is at /api/usage.",
			);
		}
		await serveStatic(options.webRoot, pathname, res, headOnly, {
			...SECURITY_HEADERS,
		});
	};

	const server = createServer((req, res) => {
		track(
			handle(req, res).catch((error) => {
				log(`Request failed: ${String(error)}`);
				if (!res.headersSent) sendText(res, 500, "Internal error");
				else res.end();
			}),
		);
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port, HOST, () => {
			server.off("error", reject);
			resolve();
		});
	});
	const bound = server.address() as AddressInfo;
	port = bound.port;

	const watcher = watchSources(
		options.watchTargets,
		() => void push(),
		options.debounceMs ?? 250,
	);
	const timer = setInterval(() => {
		watcher.refresh();
		void push();
	}, options.refreshIntervalMs ?? 30_000);
	timer.unref();

	return {
		address: bound.address,
		port,
		url: `http://${HOST}:${port}/`,
		close: async () => {
			clearInterval(timer);
			watcher.close();
			events.closeAll();
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			});
			// A read that started before still runs (and may log): wait for it.
			while (running.size > 0) await Promise.allSettled([...running]);
		},
	};
}
