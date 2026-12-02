import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	isAllowedHost,
	isSameOriginRequest,
	type RunningServer,
	type ServerOptions,
	startServer,
} from "../src/server.js";
import type { UsagePayload } from "../src/usage.js";
import {
	delay,
	fakePayload,
	openEvents,
	rawRequest,
	request,
	within,
} from "./helpers.js";

let dir: string;
let server: RunningServer | null = null;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "aum-server-"));
});

afterEach(async () => {
	await server?.close();
	server = null;
	await rm(dir, { recursive: true, force: true });
});

/** Starts a server on a free port; each read returns the next number. */
async function start(
	overrides: Partial<ServerOptions> = {},
): Promise<RunningServer> {
	let reads = 0;
	server = await startServer({
		port: 0,
		readUsage: async () => fakePayload(++reads),
		webRoot: null,
		watchTargets: [],
		log: () => {},
		...overrides,
	});
	return server;
}

describe("isAllowedHost", () => {
	it("accepts 127.0.0.1 and localhost on the server's port, in any case", () => {
		expect(isAllowedHost("127.0.0.1:4747", 4747)).toBe(true);
		expect(isAllowedHost("localhost:4747", 4747)).toBe(true);
		expect(isAllowedHost("LocalHost:4747", 4747)).toBe(true);
	});

	it("refuses other names, other ports, no port and no Host", () => {
		expect(isAllowedHost("evil.example:4747", 4747)).toBe(false);
		expect(isAllowedHost("127.0.0.1:4748", 4747)).toBe(false);
		expect(isAllowedHost("127.0.0.1", 4747)).toBe(false);
		expect(isAllowedHost("localhost.evil.example:4747", 4747)).toBe(false);
		expect(isAllowedHost("[::1]:4747", 4747)).toBe(false);
		expect(isAllowedHost(undefined, 4747)).toBe(false);
	});
});

describe("isSameOriginRequest", () => {
	it("accepts the dashboard itself, a typed URL and tools without the headers", () => {
		expect(isSameOriginRequest({}, 4747)).toBe(true);
		expect(isSameOriginRequest({ "sec-fetch-site": "none" }, 4747)).toBe(true);
		expect(
			isSameOriginRequest(
				{ "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:4747" },
				4747,
			),
		).toBe(true);
		expect(isSameOriginRequest({ origin: "http://localhost:4747" }, 4747)).toBe(
			true,
		);
	});

	it("refuses requests from other sites, other ports and opaque origins", () => {
		for (const site of ["cross-site", "same-site"]) {
			expect(isSameOriginRequest({ "sec-fetch-site": site }, 4747), site).toBe(
				false,
			);
		}
		for (const origin of [
			"https://evil.example",
			"http://localhost:3000",
			"http://127.0.0.1:4748",
			"https://127.0.0.1:4747",
			"null",
		]) {
			expect(isSameOriginRequest({ origin }, 4747), origin).toBe(false);
		}
	});
});

describe("startServer", () => {
	it("listens on 127.0.0.1 only", async () => {
		const { address, url } = await start();
		expect(address).toBe("127.0.0.1");
		expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
	});

	it("waits on close for reads still running, and what they log", async () => {
		const logged: string[] = [];
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let started = 0;
		const running = await start({
			readUsage: async () => {
				started++;
				await held;
				throw new Error("late");
			},
			log: (message) => logged.push(message),
		});
		// One read for a request, one for the live stream's first message.
		void request(running.port, "/api/usage").catch(() => {});
		const events = await openEvents(running.port);
		try {
			while (started < 2) await delay(5);
			let closed = false;
			const closing = running.close().then(() => {
				closed = true;
			});
			server = null;
			await delay(50);
			expect(closed).toBe(false);
			release();
			await within(closing, 2000);
			expect(logged).toEqual([
				"Reading usage failed: Error: late",
				"Reading usage failed: Error: late",
			]);
		} finally {
			release();
			events.close();
		}
	});

	it("refuses a request whose Host is another name (DNS rebinding)", async () => {
		const { port } = await start();
		const res = await request(
			port,
			"/api/usage",
			"GET",
			`evil.example:${port}`,
		);
		expect(res.status).toBe(403);
		expect(res.body).not.toContain("generatedAt");
	});

	it("refuses a request another site's page makes, before doing any work", async () => {
		let reads = 0;
		const { port } = await start({
			readUsage: async () => fakePayload(++reads),
		});
		const host = `127.0.0.1:${port}`;
		const crossSite = await rawRequest(port, "GET /api/usage HTTP/1.1", {
			Host: host,
			"Sec-Fetch-Site": "cross-site",
		});
		expect(crossSite.status).toBe(403);
		const otherOrigin = await rawRequest(port, "GET /api/events HTTP/1.1", {
			Host: host,
			Origin: "https://evil.example",
		});
		expect(otherOrigin.status).toBe(403);
		expect(reads).toBe(0);
		const own = await rawRequest(port, "GET /api/usage HTTP/1.1", {
			Host: host,
			"Sec-Fetch-Site": "same-origin",
			Origin: `http://${host}`,
		});
		expect(own.status).toBe(200);
	});

	it("refuses a request without a Host header", async () => {
		const { port } = await start();
		const res = await rawRequest(port, "GET /api/usage HTTP/1.0", {});
		expect(res.status).toBe(403);
	});

	it("refuses an absolute URL in the request line", async () => {
		const { port } = await start();
		const res = await rawRequest(
			port,
			"GET http://evil.example/api/usage HTTP/1.1",
			{ Host: `127.0.0.1:${port}` },
		);
		expect(res.status).toBe(400);
	});

	it("serves the usage as JSON, never cached, with security headers", async () => {
		const { port } = await start();
		const res = await request(port, "/api/usage");
		expect(res.status).toBe(200);
		expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
		expect(res.headers["cache-control"]).toBe("no-store");
		expect(res.headers["x-content-type-options"]).toBe("nosniff");
		expect(res.headers["content-security-policy"]).toContain(
			"frame-ancestors 'none'",
		);
		expect(res.headers["access-control-allow-origin"]).toBeUndefined();
		expect(JSON.parse(res.body)).toEqual(fakePayload(1));
	});

	it("reads again for every request", async () => {
		const { port } = await start();
		await request(port, "/api/usage");
		const second = await request(port, "/api/usage");
		expect(JSON.parse(second.body).generatedAt).toBe(2);
	});

	it("also answers on localhost", async () => {
		const { port } = await start();
		const res = await request(port, "/api/usage", "GET", `localhost:${port}`);
		expect(res.status).toBe(200);
	});

	it("answers HEAD with headers only", async () => {
		const { port } = await start();
		const res = await request(port, "/api/usage", "HEAD");
		expect(res.status).toBe(200);
		expect(res.body).toBe("");
	});

	it("refuses other methods", async () => {
		const { port } = await start();
		const res = await request(port, "/api/usage", "POST");
		expect(res.status).toBe(405);
		expect(res.headers.allow).toBe("GET, HEAD");
	});

	it("answers 500 without details when reading fails", async () => {
		const logged: string[] = [];
		const { port } = await start({
			readUsage: async () => {
				throw new Error("EACCES: /secret/path");
			},
			log: (message) => logged.push(message),
		});
		const res = await request(port, "/api/usage");
		expect(res.status).toBe(500);
		expect(res.body).not.toContain("/secret/path");
		expect(logged.join()).toContain("EACCES");
	});

	it("answers 404 for unknown API paths", async () => {
		const { port } = await start();
		expect((await request(port, "/api/other")).status).toBe(404);
	});

	it("says the UI isn't built when there is no web folder", async () => {
		const { port } = await start();
		const res = await request(port, "/");
		expect(res.status).toBe(404);
		expect(res.body).toContain("/api/usage");
	});

	it("reports a port in use", async () => {
		const { port } = await start();
		await expect(
			startServer({
				port,
				readUsage: async () => fakePayload(0),
				webRoot: null,
				watchTargets: [],
			}),
		).rejects.toMatchObject({ code: "EADDRINUSE" });
	});
});

describe("static files", () => {
	let web: string;

	beforeEach(async () => {
		web = join(dir, "web");
		await mkdir(join(web, "assets"), { recursive: true });
		await writeFile(join(web, "index.html"), "<p>dashboard</p>");
		await writeFile(join(web, "assets", "app.js"), "console.log(1)");
		await writeFile(join(web, ".env"), "SECRET=1");
		await writeFile(join(dir, "outside.txt"), "outside");
	});

	it("serves index.html at / and files by path, with their type", async () => {
		const { port } = await start({ webRoot: web });
		const index = await request(port, "/");
		expect(index.status).toBe(200);
		expect(index.headers["content-type"]).toBe("text/html; charset=utf-8");
		expect(index.body).toBe("<p>dashboard</p>");
		const js = await request(port, "/assets/app.js?v=1");
		expect(js.headers["content-type"]).toBe("text/javascript; charset=utf-8");
		expect(js.body).toBe("console.log(1)");
	});

	it("refuses paths that climb out of the folder", async () => {
		const { port } = await start({ webRoot: web });
		for (const path of [
			"/../outside.txt",
			"/%2e%2e/outside.txt",
			"/assets/%2e%2e%2f%2e%2e%2foutside.txt",
			"/assets%5c..%5c..%5coutside.txt",
		]) {
			const res = await request(port, path);
			expect(res.status, path).toBe(404);
			expect(res.body, path).not.toContain("outside");
		}
	});

	it("refuses hidden files", async () => {
		const { port } = await start({ webRoot: web });
		const res = await request(port, "/.env");
		expect(res.status).toBe(404);
		expect(res.body).not.toContain("SECRET");
	});

	it("serves a link to a normal file inside the folder", async () => {
		await symlink(join(web, "assets", "app.js"), join(web, "alias.js"));
		await symlink(join(web, "assets"), join(web, "assets-alias"));
		const { port } = await start({ webRoot: web });
		for (const path of ["/alias.js", "/assets-alias/app.js"]) {
			const res = await request(port, path);
			expect(res.status, path).toBe(200);
			expect(res.body, path).toBe("console.log(1)");
		}
	});

	it("doesn't serve a hidden file through a link inside the folder", async () => {
		await symlink(join(web, ".env"), join(web, "env.txt"));
		await mkdir(join(web, ".hidden"));
		await writeFile(join(web, ".hidden", "x.txt"), "SECRET=2");
		await symlink(join(web, ".hidden"), join(web, "shown"));
		const { port } = await start({ webRoot: web });
		for (const path of ["/env.txt", "/shown/x.txt"]) {
			const res = await request(port, path);
			expect(res.status, path).toBe(404);
			expect(res.body, path).not.toContain("SECRET");
		}
	});

	it("doesn't follow a link that leads outside the folder", async () => {
		await symlink(join(dir, "outside.txt"), join(web, "link.txt"));
		await symlink(dir, join(web, "linked-dir"));
		const { port } = await start({ webRoot: web });
		expect((await request(port, "/link.txt")).status).toBe(404);
		expect((await request(port, "/linked-dir/outside.txt")).status).toBe(404);
	});

	it("answers 404 for a folder or a missing file", async () => {
		const { port } = await start({ webRoot: web });
		expect((await request(port, "/assets")).status).toBe(404);
		expect((await request(port, "/missing.js")).status).toBe(404);
	});
});

describe("live updates (/api/events)", () => {
	it("sends the current usage as soon as the page connects", async () => {
		const { port } = await start();
		const events = await openEvents(port);
		expect(events.status).toBe(200);
		expect(await within(events.next(), 2000)).toEqual(fakePayload(1));
		events.close();
	});

	it("pushes an update when a watched file changes", async () => {
		const watched = join(dir, "watched");
		await mkdir(watched);
		const { port } = await start({
			watchTargets: [{ path: watched, recursive: false }],
			debounceMs: 20,
		});
		const events = await openEvents(port);
		await within(events.next(), 2000);
		await delay(100); // let the watcher settle (macOS FSEvents)
		await writeFile(join(watched, "claude-rate-limits.json"), "{}");
		expect(await within(events.next(), 3000)).toMatchObject({
			generatedAt: 2,
		});
		events.close();
	});

	it("watches subfolders when asked (Codex sessions/YYYY/MM/DD)", async () => {
		const sessions = join(dir, "sessions");
		await mkdir(join(sessions, "2026", "12", "01"), { recursive: true });
		const { port } = await start({
			watchTargets: [{ path: sessions, recursive: true }],
			debounceMs: 20,
		});
		const events = await openEvents(port);
		await within(events.next(), 2000);
		await delay(100);
		await writeFile(
			join(sessions, "2026", "12", "01", "rollout.jsonl"),
			"{}\n",
		);
		expect(await within(events.next(), 3000)).toMatchObject({
			generatedAt: 2,
		});
		events.close();
	});

	it("pushes on a timer too, because states change with time alone", async () => {
		const { port } = await start({ refreshIntervalMs: 50 });
		const events = await openEvents(port);
		await within(events.next(), 2000);
		expect(await within(events.next(), 2000)).toMatchObject({
			generatedAt: 2,
		});
		events.close();
	});

	it("doesn't read the sources while no page is connected", async () => {
		let reads = 0;
		await start({
			readUsage: async () => fakePayload(++reads),
			refreshIntervalMs: 20,
		});
		await delay(150);
		expect(reads).toBe(0);
	});

	it("never sends an older read after a newer one", async () => {
		// The first read is slow; a change arrives meanwhile. The push must
		// read again afterwards instead of reusing the slow, older read.
		let reads = 0;
		const watched = join(dir, "watched");
		await mkdir(watched);
		const { port } = await start({
			readUsage: async () => {
				const n = ++reads;
				if (n === 1) await delay(300);
				return fakePayload(n);
			},
			watchTargets: [{ path: watched, recursive: false }],
			debounceMs: 10,
		});
		const events = await openEvents(port);
		await delay(100);
		await writeFile(join(watched, "f"), "x");
		const first = (await within(events.next(), 3000)) as UsagePayload;
		const second = (await within(events.next(), 3000)) as UsagePayload;
		expect([first.generatedAt, second.generatedAt]).toEqual([1, 2]);
		events.close();
	});

	it("reads again for a change even while a page request is reading", async () => {
		// A GET /api/usage read starts before the change; the push for the
		// change must not reuse it, or it would send numbers from before.
		let reads = 0;
		const watched = join(dir, "watched");
		await mkdir(watched);
		await delay(300); // macOS can report the mkdir late, as a change
		const { port } = await start({
			readUsage: async () => {
				const n = ++reads;
				if (n === 2) await delay(400);
				return fakePayload(n);
			},
			watchTargets: [{ path: watched, recursive: false }],
			debounceMs: 10,
		});
		const events = await openEvents(port);
		expect(await within(events.next(), 2000)).toMatchObject({
			generatedAt: 1,
		});
		const page = request(port, "/api/usage");
		await delay(50);
		await writeFile(join(watched, "f"), "x");
		const pushed = (await within(events.next(), 3000)) as UsagePayload;
		expect(pushed.generatedAt).toBeGreaterThan(2);
		expect(JSON.parse((await page).body).generatedAt).toBe(2);
		events.close();
	});

	it("still reads again for a change when the read before it failed", async () => {
		let reads = 0;
		const watched = join(dir, "watched");
		await mkdir(watched);
		await delay(300); // macOS can report the mkdir late, as a change
		const { port } = await start({
			readUsage: async () => {
				const n = ++reads;
				if (n === 1) {
					await delay(300);
					throw new Error("read failed");
				}
				return fakePayload(n);
			},
			watchTargets: [{ path: watched, recursive: false }],
			debounceMs: 10,
		});
		const events = await openEvents(port);
		await delay(100);
		await writeFile(join(watched, "f"), "x");
		// No timer tick within the test (default 30 s): only the queued read
		// can produce this.
		expect(await within(events.next(), 3000)).toMatchObject({
			generatedAt: 2,
		});
		events.close();
	});

	it("limits how many streams can be open", async () => {
		const { port } = await start({ maxEventClients: 1 });
		const first = await openEvents(port);
		const second = await openEvents(port);
		expect(second.status).toBe(503);
		first.close();
		await delay(50);
		const third = await openEvents(port);
		expect(third.status).toBe(200);
		third.close();
	});

	it("refuses HEAD on the stream", async () => {
		const { port } = await start();
		expect((await request(port, "/api/events", "HEAD")).status).toBe(405);
	});
});
