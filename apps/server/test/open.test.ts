import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { argsFrom } from "../src/config.js";
import { browserCommand, openInBrowser, runningMonitor } from "../src/open.js";
import { type RunningServer, startServer } from "../src/server.js";
import { fakePayload } from "./helpers.js";

const run = promisify(execFile);

const URL_ = "http://127.0.0.1:4747/";

describe("argsFrom", () => {
	it("accepts no arguments or --open", () => {
		expect(argsFrom([])).toEqual({ open: false });
		expect(argsFrom(["--open"])).toEqual({ open: true });
	});

	it.each([[["--opn"]], [["--open", "x"]], [["open"]], [["--open=1"]]])(
		"refuses %j",
		(argv) => {
			expect(argsFrom(argv)).toBeNull();
		},
	);
});

describe("browserCommand", () => {
	it.each([
		["darwin", { command: "open", args: [URL_] }],
		["linux", { command: "xdg-open", args: [URL_] }],
		["freebsd", { command: "xdg-open", args: [URL_] }],
		["win32", { command: "cmd", args: ["/c", "start", "", URL_] }],
	] as const)("on %s", (platform, expected) => {
		expect(browserCommand(platform, URL_)).toEqual(expected);
	});
});

describe("openInBrowser", () => {
	function fakeSpawn(finish: (child: EventEmitter) => void) {
		const calls: unknown[][] = [];
		const run = (command: string, args: string[], options: object) => {
			calls.push([command, args, options]);
			// unref() would let Node exit before the opener finishes when
			// nothing else runs (the "already running" case): exit code 13.
			const child = Object.assign(new EventEmitter(), {
				unref: () => {
					throw new Error("the opener must not be unref'd");
				},
			});
			queueMicrotask(() => finish(child));
			return child as never;
		};
		return { run, calls };
	}

	it("runs the opener without a shell, detached, and reports success", async () => {
		const fake = fakeSpawn((child) => child.emit("exit", 0));
		expect(await openInBrowser(URL_, "darwin", fake.run)).toBe(true);
		expect(fake.calls).toEqual([
			["open", [URL_], { stdio: "ignore", detached: true }],
		]);
	});

	it("reports a failing opener", async () => {
		const fake = fakeSpawn((child) => child.emit("exit", 3));
		expect(await openInBrowser(URL_, "linux", fake.run)).toBe(false);
	});

	it("reports a missing opener", async () => {
		const fake = fakeSpawn((child) =>
			child.emit("error", Object.assign(new Error("x"), { code: "ENOENT" })),
		);
		expect(await openInBrowser(URL_, "linux", fake.run)).toBe(false);
	});

	it("stops waiting for an opener that stays running, counting it as opened", async () => {
		vi.useFakeTimers();
		try {
			const fake = fakeSpawn(() => {
				// Like xdg-open running the browser in the foreground: no exit.
			});
			let result: boolean | undefined;
			void openInBrowser(URL_, "linux", fake.run, 3000).then((opened) => {
				result = opened;
			});
			await vi.advanceTimersByTimeAsync(2999);
			expect(result).toBeUndefined();
			await vi.advanceTimersByTimeAsync(1);
			expect(result).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("ignores an exit after it stopped waiting", async () => {
		vi.useFakeTimers();
		try {
			let child: EventEmitter | undefined;
			const fake = fakeSpawn((c) => {
				child = c;
			});
			const result = openInBrowser(URL_, "linux", fake.run, 10);
			await vi.advanceTimersByTimeAsync(10);
			child?.emit("exit", 1);
			expect(await result).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("runningMonitor", () => {
	let monitor: RunningServer | null = null;
	let other: Server | null = null;

	afterEach(async () => {
		await monitor?.close();
		monitor = null;
		await new Promise((resolve) =>
			other ? other.close(resolve) : resolve(null),
		);
		other = null;
	});

	async function serveOther(
		handler: Parameters<typeof createServer>[1],
	): Promise<string> {
		other = createServer(handler);
		await new Promise<void>((resolve) =>
			other?.listen(0, "127.0.0.1", resolve),
		);
		return `http://127.0.0.1:${(other.address() as AddressInfo).port}/`;
	}

	it("recognizes the monitor's server with its dashboard", async () => {
		const webRoot = await mkdtemp(join(tmpdir(), "aum-open-"));
		try {
			await writeFile(join(webRoot, "index.html"), "<!doctype html>");
			monitor = await startServer({
				port: 0,
				readUsage: async () => fakePayload(1),
				webRoot,
				watchTargets: [],
				log: () => {},
			});
			expect(await runningMonitor(monitor.url)).toBe("dashboard");
		} finally {
			await rm(webRoot, { recursive: true, force: true });
		}
	});

	it("tells a monitor without the dashboard build apart", async () => {
		monitor = await startServer({
			port: 0,
			readUsage: async () => fakePayload(1),
			webRoot: null,
			watchTargets: [],
			log: () => {},
		});
		expect(await runningMonitor(monitor.url)).toBe("api-only");
	});

	it.each([
		["another JSON", 200, '{"generatedAt": 1, "tools": {}}'],
		["text", 200, "hello"],
		["an error status", 500, JSON.stringify(fakePayload(1))],
	])("refuses a server answering %s", async (_, status, body) => {
		const url = await serveOther((_req, res) => {
			res.writeHead(status, { "content-type": "application/json" });
			res.end(body);
		});
		expect(await runningMonitor(url)).toBeNull();
	});

	it("doesn't follow a redirect", async () => {
		monitor = await startServer({
			port: 0,
			readUsage: async () => fakePayload(1),
			webRoot: null,
			watchTargets: [],
			log: () => {},
		});
		const target = monitor.url;
		const url = await serveOther((_req, res) => {
			res.writeHead(302, { location: `${target}api/usage` });
			res.end();
		});
		expect(await runningMonitor(url)).toBeNull();
	});

	it("gives up on a server that doesn't answer", async () => {
		const url = await serveOther(() => {
			// Never answers.
		});
		const started = Date.now();
		expect(await runningMonitor(url, 100)).toBeNull();
		expect(Date.now() - started).toBeLessThan(2000);
		other?.closeAllConnections();
	});

	it("gives up on a server that switches protocols", async () => {
		// Node closes such a request with no error and no abort.
		const upgrading = createNetServer((socket) => {
			socket.once("data", () =>
				socket.write(
					"HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n",
				),
			);
		});
		await new Promise<void>((resolve) =>
			upgrading.listen(0, "127.0.0.1", resolve),
		);
		try {
			const { port } = upgrading.address() as AddressInfo;
			const started = Date.now();
			expect(
				await runningMonitor(`http://127.0.0.1:${port}/`, 1000),
			).toBeNull();
			expect(Date.now() - started).toBeLessThan(500);
		} finally {
			await new Promise((resolve) => upgrading.close(resolve));
		}
	});

	it("doesn't wait for the body of a failed answer, like fetch", async () => {
		const url = await serveOther((_req, res) => {
			res.writeHead(404, { "content-type": "text/plain" });
			res.write("Not found, slowly");
			// Never ends.
		});
		const started = Date.now();
		expect(await runningMonitor(url, 1000)).toBeNull();
		expect(Date.now() - started).toBeLessThan(500);
		other?.closeAllConnections();
	});

	it("takes a 304 for the page as no dashboard, like fetch did", async () => {
		const usage = JSON.stringify(fakePayload(1));
		const url = await serveOther((req, res) => {
			if (req.url === "/api/usage") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(usage);
			} else {
				res.writeHead(304);
				res.end();
			}
		});
		expect(await runningMonitor(url)).toBe("api-only");
	});

	it("gives both requests one time limit together", async () => {
		const usage = JSON.stringify(fakePayload(1));
		const url = await serveOther((req, res) => {
			// Each answer alone fits in the limit; both together don't.
			setTimeout(() => {
				const isApi = req.url === "/api/usage";
				res.writeHead(200, {
					"content-type": isApi ? "application/json" : "text/html",
				});
				res.end(isApi ? usage : "<!doctype html>");
			}, 150);
		});
		expect(await runningMonitor(url, 250)).toBeNull();
		expect(await runningMonitor(url, 1000)).toBe("dashboard");
	});

	it("connects straight to the port, even with proxy settings on", async () => {
		monitor = await startServer({
			port: 0,
			readUsage: async () => fakePayload(1),
			webRoot: null,
			watchTargets: [],
			log: () => {},
		});
		const proxied: string[] = [];
		const proxy = await serveOther((req, res) => {
			proxied.push(req.url ?? "");
			res.writeHead(502);
			res.end();
		});
		// Node reads proxy settings at startup: a new process with them on.
		const open = fileURLToPath(new URL("../src/open.ts", import.meta.url));
		const script = `const { runningMonitor } = await import(${JSON.stringify(open)});
process.stdout.write(String(await runningMonitor(${JSON.stringify(monitor.url)})));`;
		const { stdout } = await run(
			process.execPath,
			["--input-type=module", "--eval", script],
			{
				env: {
					...process.env,
					NODE_USE_ENV_PROXY: "1",
					HTTP_PROXY: proxy,
					http_proxy: proxy,
					NO_PROXY: "localhost",
					no_proxy: "localhost",
				},
			},
		);
		expect(proxied).toEqual([]);
		expect(stdout).toBe("api-only");
	});

	it("is false when nothing listens", async () => {
		const url = await serveOther(() => {});
		await new Promise((resolve) => other?.close(resolve));
		other = null;
		expect(await runningMonitor(url)).toBeNull();
	});
});
