/**
 * Privacy checks for the whole server, end to end: real session logs on disk,
 * read by the same code `main.ts` wires up, served over HTTP and the live
 * stream. The logs hold a marker everywhere conversation content can be
 * (prompts, answers, thinking, tool input and output, instructions, paths),
 * including in lines that look like the ones the parsers read and in broken
 * JSON (V8's JSON.parse errors can quote about 10 characters of the text
 * around the error). The marker must never come out: not in a response, not
 * in an update, not in the log, not on stdout or stderr.
 */
import dc from "node:diagnostics_channel";
import {
	appendFile,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { nodeFiles } from "@ai-usage-monitor/core/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RunningServer, startServer } from "../src/server.js";
import { type UsagePayload, usageReader } from "../src/usage.js";
import { request, within } from "./helpers.js";

/**
 * Stands for conversation content: must never leave the logs. Short enough
 * to fit whole in the text a JSON.parse error quotes.
 */
const MARKER = "Xq7LEAKz";
const LEAK = /xq7leakz/i;

const SESSION = "0b9a3c1e-1111-4000-8000-00000000c1a0";
const CODEX_SESSION = "01a2337e-aaaa-7000-8000-00000000c0de";

let root: string;
let server: RunningServer | null = null;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "aum-privacy-"));
});

afterEach(async () => {
	await server?.close();
	server = null;
	vi.restoreAllMocks();
	await rm(root, { recursive: true, force: true });
});

/** A time a minute before `now` (Unix seconds), as the logs write it. */
function iso(now: number, secondsBefore = 60): string {
	return new Date((now - secondsBefore) * 1000).toISOString();
}

/**
 * A broken JSON line that passes the parsers' keyword filters. The marker is
 * an unquoted value, so JSON.parse's error message quotes it.
 */
function brokenLine(keywords: readonly string[]): string {
	const keys = keywords.map((key) => `"${key}":1`).join(",");
	return `{${keys},"text":${MARKER}}`;
}

/** A Claude Code session log with the marker in every free-text field. */
function claudeLog(now: number): string {
	const at = iso(now);
	return [
		{
			type: "user",
			timestamp: at,
			sessionId: SESSION,
			cwd: `/Users/u/${MARKER}-project`,
			gitBranch: `${MARKER}-branch`,
			message: { role: "user", content: `${MARKER} prompt` },
		},
		{
			type: "assistant",
			timestamp: at,
			sessionId: SESSION,
			requestId: "req_privacy_1",
			cwd: `/Users/u/${MARKER}-project`,
			message: {
				id: "msg_privacy_1",
				role: "assistant",
				model: "claude-opus-5-5",
				content: [
					{ type: "thinking", thinking: `${MARKER} thinking` },
					{ type: "text", text: `${MARKER} answer` },
					{
						type: "tool_use",
						id: "toolu_1",
						name: "Bash",
						input: { command: `cat ${MARKER}.txt` },
					},
				],
				usage: {
					input_tokens: 10,
					output_tokens: 200,
					cache_creation_input_tokens: 1000,
					cache_read_input_tokens: 5000,
				},
			},
		},
		// A tool result whose text mentions the keywords the parser looks for.
		{
			type: "user",
			timestamp: at,
			message: {
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "toolu_1",
						content: `{"type":"assistant","usage":{},"model":"${MARKER}"}`,
					},
				],
			},
		},
		{ type: "summary", summary: `${MARKER} summary`, leafUuid: "x" },
	]
		.map((line) => JSON.stringify(line))
		.concat(brokenLine(["assistant", "usage"]))
		.join("\n")
		.concat("\n");
}

/** A Codex session log with the marker in every free-text field. */
function codexLog(now: number): string {
	const at = iso(now);
	return [
		{
			timestamp: at,
			type: "session_meta",
			payload: {
				id: CODEX_SESSION,
				cwd: `/Users/u/${MARKER}-project`,
				base_instructions: { text: `${MARKER} instructions` },
				git: { branch: `${MARKER}-branch` },
			},
		},
		{
			timestamp: at,
			type: "turn_context",
			payload: {
				model: "gpt-6.2-sol",
				cwd: `/Users/u/${MARKER}-project`,
				user_instructions: `${MARKER} user instructions`,
			},
		},
		{
			timestamp: at,
			type: "event_msg",
			payload: { type: "user_message", message: `${MARKER} prompt` },
		},
		{
			timestamp: at,
			type: "response_item",
			payload: {
				type: "message",
				role: "assistant",
				content: [{ type: "output_text", text: `${MARKER} answer` }],
			},
		},
		{
			timestamp: at,
			type: "event_msg",
			payload: { type: "agent_reasoning", text: `${MARKER} reasoning` },
		},
		{
			timestamp: at,
			type: "token_usage_record",
			payload: {
				thread_id: CODEX_SESSION,
				session_id: CODEX_SESSION,
				response_id: "resp_privacy_1",
				usage: {
					input_tokens: 1200,
					cached_input_tokens: 1000,
					output_tokens: 300,
				},
			},
		},
		{
			timestamp: at,
			type: "event_msg",
			payload: {
				type: "token_count",
				info: {
					last_token_usage: { input_tokens: 1200, output_tokens: 300 },
					total_token_usage: { input_tokens: 1200, output_tokens: 300 },
				},
				rate_limits: {
					limit_id: "codex",
					primary: {
						used_percent: 35,
						window_minutes: 300,
						resets_at: now + 3600,
					},
					secondary: {
						used_percent: 45.5,
						window_minutes: 10080,
						resets_at: now + 86_400,
					},
					plan_type: "plus",
				},
			},
		},
		// Conversation text that mentions every keyword the parsers look for.
		{
			timestamp: at,
			type: "response_item",
			payload: {
				type: "message",
				role: "user",
				content: [
					{
						type: "input_text",
						text: `"token_count" "rate_limits" "token_usage_record" "turn_context" "session_meta" ${MARKER}`,
					},
				],
			},
		},
	]
		.map((line) => JSON.stringify(line))
		.concat(brokenLine(["token_count", "rate_limits"]))
		.concat(brokenLine(["turn_context", "session_meta"]))
		.join("\n")
		.concat("\n");
}

/** Writes Claude Code's and Codex's folders under `root`, as on a real computer. */
async function writeSources(now: number) {
	const claudeProjectsDir = join(root, ".claude", "projects");
	const project = join(claudeProjectsDir, `-Users-u-${MARKER}-project`);
	await mkdir(join(project, SESSION, "subagents"), { recursive: true });
	await writeFile(join(project, `${SESSION}.jsonl`), claudeLog(now));
	await writeFile(
		join(project, SESSION, "subagents", "agent-a1.jsonl"),
		claudeLog(now),
	);

	const codexHome = join(root, ".codex");
	const day = join(codexHome, "sessions", "2026", "12", "02");
	await mkdir(day, { recursive: true });
	await writeFile(
		join(day, `rollout-2026-12-02T10-00-00-${CODEX_SESSION}.jsonl`),
		codexLog(now),
	);

	// What the status-line script saves: numbers only.
	const snapshotDir = join(root, ".cache", "ai-usage-monitor");
	await mkdir(snapshotDir, { recursive: true, mode: 0o700 });
	await writeFile(
		join(snapshotDir, "claude-rate-limits.json"),
		JSON.stringify({
			captured_at: now - 60,
			rate_limits: {
				five_hour: { used_percentage: 24, resets_at: now + 3600 },
				seven_day: { used_percentage: 41, resets_at: now + 86_400 },
			},
		}),
		{ mode: 0o600 },
	);

	return {
		dirs: { claudeProjectsDir, codexHome, snapshotDir },
		claudeLogPath: join(project, `${SESSION}.jsonl`),
		codexLogPath: join(
			day,
			`rollout-2026-12-02T10-00-00-${CODEX_SESSION}.jsonl`,
		),
	};
}

/**
 * Lines a running session adds later, read incrementally (only what's new
 * since the last read): a new reply with its tokens, new quota numbers (Codex
 * 5-hour at 50%), and the marker again everywhere, broken lines included.
 */
function laterLines(now: number) {
	const at = iso(now, 0);
	const claude = {
		type: "assistant",
		timestamp: at,
		sessionId: SESSION,
		requestId: "req_privacy_2",
		cwd: `/Users/u/${MARKER}-project`,
		message: {
			id: "msg_privacy_2",
			role: "assistant",
			model: "claude-opus-5-5",
			content: [{ type: "text", text: `${MARKER} later answer` }],
			usage: { input_tokens: 10, output_tokens: 700 },
		},
	};
	const codex = [
		{
			timestamp: at,
			type: "event_msg",
			payload: { type: "user_message", message: `${MARKER} later prompt` },
		},
		{
			timestamp: at,
			type: "token_usage_record",
			payload: {
				thread_id: CODEX_SESSION,
				session_id: CODEX_SESSION,
				response_id: "resp_privacy_2",
				usage: {
					input_tokens: 100,
					cached_input_tokens: 0,
					output_tokens: 900,
				},
			},
		},
		{
			timestamp: at,
			type: "event_msg",
			payload: {
				type: "token_count",
				rate_limits: {
					limit_id: "codex",
					primary: {
						used_percent: 50,
						window_minutes: 300,
						resets_at: now + 3600,
					},
					secondary: {
						used_percent: 46,
						window_minutes: 10080,
						resets_at: now + 86_400,
					},
					plan_type: "plus",
				},
			},
		},
	];
	const lines = (items: readonly unknown[], broken: string) =>
		items
			.map((line) => JSON.stringify(line))
			.concat(broken)
			.join("\n")
			.concat("\n");
	return {
		claude: lines([claude], brokenLine(["assistant", "usage"])),
		codex: lines(codex, brokenLine(["token_count", "rate_limits"])),
	};
}

/**
 * One clock for a whole session (Unix seconds): now, or 2 minutes later just
 * after local midnight, so every fixture line (up to a minute old) counts in
 * "today" and "this week" for every read.
 */
function sessionNow(): number {
	const now = Math.floor(Date.now() / 1000);
	const at = new Date(now * 1000);
	const sinceMidnight =
		at.getHours() * 3600 + at.getMinutes() * 60 + at.getSeconds();
	return sinceMidnight < 120 ? now + 120 : now;
}

/**
 * Starts the server as `main.ts` does, on the sources under `root`, with one
 * clock. A refresh every 200 ms, so an update never waits on a file-watch
 * event (the watcher has its own tests).
 */
async function startOnSources(log: (message: string) => void) {
	const now = sessionNow();
	const sources = await writeSources(now);
	const { dirs } = sources;
	const filesBefore = await tree();
	const readUsage = usageReader({ files: nodeFiles, ...dirs });
	server = await startServer({
		port: 0,
		readUsage: () => readUsage(now),
		webRoot: null,
		watchTargets: [
			{ path: dirs.snapshotDir, recursive: false },
			{ path: join(dirs.codexHome, "sessions"), recursive: true },
			{ path: join(dirs.codexHome, "archived_sessions"), recursive: true },
		],
		refreshIntervalMs: 200,
		log,
	});
	return { running: server, now, filesBefore, ...sources };
}

/** Fails unless the payload really holds the numbers read from the logs. */
function expectParsed(payload: UsagePayload) {
	const { claude, codex } = payload.tools;
	expect(claude.usage.state).toBe("ok");
	expect(codex.usage.state).toBe("ok");
	expect(claude.tokens?.map((row) => row.model)).toEqual(["claude-opus-5-5"]);
	expect(codex.tokens?.map((row) => row.model)).toEqual(["gpt-6.2-sol"]);
}

/** Codex's 5-hour percentage in `payload`, `null` if unavailable. */
function codexFiveHour(payload: UsagePayload): number | null {
	const { usage } = payload.tools.codex;
	return usage.state === "unavailable"
		? null
		: usage.windows.fiveHour.usedPercent;
}

/** Output tokens today, per tool: `[claude, codex]`. */
function outputToday(payload: UsagePayload): number[] {
	const { claude, codex } = payload.tools;
	return [claude, codex].map((tool) =>
		(tool.tokens ?? []).reduce((sum, row) => sum + row.today.output, 0),
	);
}

/**
 * `/api/events` exactly as sent: headers, comments and every message.
 * HTTP/1.0, so the body isn't split into chunks.
 */
function rawEvents(port: number) {
	const socket = connect(port, "127.0.0.1");
	let text = "";
	/** Why the stream stopped, once it has: waits then fail at once. */
	let stopped: Error | null = null;
	const waiting = new Set<() => void>();
	const wake = () => {
		for (const check of waiting) check();
	};
	// One lifecycle: an error, if any, then always `close`.
	const ended = new Promise<string>((resolve, reject) => {
		socket.on("error", (error) => {
			stopped ??= error;
			reject(error);
		});
		socket.on("close", () => {
			stopped ??= new Error("the server ended the stream");
			resolve(text);
			wake();
		});
	});
	// Reported where the test waits for it (`finish`), never as unhandled.
	ended.catch(() => {});
	socket.setEncoding("utf8");
	socket.on("data", (chunk: string) => {
		text += chunk;
		wake();
	});
	socket.write(`GET /api/events HTTP/1.0\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
	const updates = () =>
		[...text.matchAll(/^event: usage\ndata: (.*)\n\n/gm)].map(
			([, data = ""]) => JSON.parse(data) as UsagePayload,
		);
	return {
		/** The whole stream, once the server has ended it (5 s at most). */
		finish: () => within(ended, 5000),
		/** The first update that passes `test`; fails if the stream stops first. */
		until(test: (payload: UsagePayload) => boolean): Promise<UsagePayload> {
			const found = new Promise<UsagePayload>((resolve, reject) => {
				const check = () => {
					const update = updates().find(test);
					if (update === undefined && stopped === null) return;
					waiting.delete(check);
					if (update !== undefined) resolve(update);
					else reject(new Error(`no such update: ${stopped?.message}`));
				};
				waiting.add(check);
				check();
			});
			return within(found, 5000);
		},
	};
}

/**
 * What a dashboard sees, from start to shutdown: `/api/usage`, the live
 * stream, an update after the logs grow, `/api/usage` again, then the server
 * stops. Returns all of it exactly as received (status lines, headers,
 * bodies, the stream's comments and messages), the files before the server
 * started, and the lines added to the logs.
 */
async function dashboardSession(log: (message: string) => void) {
	const { running, now, filesBefore, claudeLogPath, codexLogPath } =
		await startOnSources(log);
	const seen: string[] = [];
	const get = async () => {
		const response = await request(running.port, "/api/usage");
		expect(response.status).toBe(200);
		seen.push(response.raw);
		const payload = JSON.parse(response.body) as UsagePayload;
		expectParsed(payload);
		return payload;
	};

	const before = await get();
	expect(codexFiveHour(before)).toBe(35);
	const stream = rawEvents(running.port);
	await stream.until(() => true);

	const later = laterLines(now);
	await appendFile(claudeLogPath, later.claude);
	await appendFile(codexLogPath, later.codex);
	// The new replies are read too, not only the quota line. Quota and tokens
	// are read separately, and a refresh can start mid-append: wait for the
	// update that has both.
	const [claudeBefore = 0, codexBefore = 0] = outputToday(before);
	const tokensAfter = `${claudeBefore + 700},${codexBefore + 900}`;
	const isAfter = (payload: UsagePayload) =>
		codexFiveHour(payload) === 50 &&
		outputToday(payload).join(",") === tokensAfter;
	expectParsed(await stream.until(isAfter));

	expect(isAfter(await get())).toBe(true);
	await running.close();
	server = null;
	seen.push(await stream.finish());
	return {
		running,
		filesBefore,
		appended: {
			[relative(root, claudeLogPath)]: later.claude,
			[relative(root, codexLogPath)]: later.codex,
		},
		seen: seen.join("\n"),
	};
}

/**
 * Every file and folder under `root`: its permissions, then its content or
 * "(folder)" (e.g. `600 {…}`).
 */
async function tree(): Promise<Record<string, string>> {
	const found: Record<string, string> = {};
	for (const name of (await readdir(root, { recursive: true })).sort()) {
		const path = join(root, name);
		const info = await stat(path);
		const mode = (info.mode & 0o7777).toString(8);
		found[name] = info.isDirectory()
			? `${mode} (folder)`
			: `${mode} ${await readFile(path, "utf8")}`;
	}
	return found;
}

describe("conversation content never leaves the logs", () => {
	it("is not in anything served, the log, stdout or stderr", async () => {
		const logged: string[] = [];
		const written: string[] = [];
		const capture = (chunk: unknown) => {
			written.push(String(chunk));
			return true;
		};
		vi.spyOn(process.stdout, "write").mockImplementation(capture);
		vi.spyOn(process.stderr, "write").mockImplementation(capture);

		const { seen } = await dashboardSession((message) => logged.push(message));

		expect(seen).toContain("HTTP/1.1 200 OK\r\n");
		expect(seen).toContain("event: usage");
		expect(seen).not.toMatch(LEAK);
		expect(logged.join("\n")).not.toMatch(LEAK);
		expect(written.join("")).not.toMatch(LEAK);
	});

	it("leaves no new or changed file", async () => {
		const { filesBefore, appended } = await dashboardSession(() => {});
		expect(Object.keys(filesBefore).length).toBeGreaterThan(5);
		// The same files and folders, unchanged but for the test's own lines.
		const expected = { ...filesBefore };
		for (const [name, lines] of Object.entries(appended)) {
			expect(expected[name], name).toBeDefined();
			expected[name] += lines;
		}
		expect(await tree()).toEqual(expected);
	});
});

describe("no network calls", () => {
	it("connects to nothing but itself, from start to shutdown", async () => {
		// Every outgoing TCP connection in this process: the test's own
		// requests to the server, and anything the server or readers start.
		// Other kinds (UDP, DNS alone, child processes) are the source scan's
		// part, below.
		const targets: string[] = [];
		const onSocket = (message: unknown) => {
			const { socket } = message as { socket: Socket };
			socket.on("connectionAttempt", (ip: string, port: number) =>
				targets.push(`${ip}:${port}`),
			);
			socket.on("lookup", (_error: unknown, address: string) =>
				targets.push(`lookup ${address}`),
			);
		};
		dc.subscribe("net.client.socket", onSocket);
		let port = 0;
		try {
			const { running } = await dashboardSession(() => {});
			expect(running.address).toBe("127.0.0.1");
			port = running.port;
		} finally {
			dc.unsubscribe("net.client.socket", onSocket);
		}
		// The test's own three connections are seen, so nothing was missed.
		expect(targets.length).toBeGreaterThanOrEqual(3);
		expect(new Set(targets)).toEqual(new Set([`127.0.0.1:${port}`]));
	});
});

/** The repository's root, from `apps/server/test`. */
const REPO = fileURLToPath(new URL("../../../", import.meta.url));

/** Every source file of the apps and packages (not tests), repo-relative. */
async function sourceFiles(): Promise<string[]> {
	const files: string[] = [];
	for (const group of ["apps", "packages"]) {
		for (const name of await readdir(join(REPO, group))) {
			const src = join(REPO, group, name, "src");
			const entries = await readdir(src, { recursive: true }).catch(() => []);
			for (const entry of entries) {
				if (/\.tsx?$/.test(entry)) files.push(`${group}/${name}/src/${entry}`);
			}
		}
	}
	return files.sort();
}

/** Node modules that open connections, and where code may import them. */
const NETWORK_MODULES: Readonly<Record<string, readonly string[]>> = {
	// The check for a monitor already on the port (127.0.0.1, no proxy), and
	// the local server itself (createServer, bound to 127.0.0.1).
	http: ["apps/server/src/open.ts", "apps/server/src/server.ts"],
	https: [],
	http2: [],
	net: [],
	tls: [],
	dgram: [],
	dns: [],
	// Opens the browser (open.ts); macOS's chmod and ls to drop ACLs (acl.ts).
	child_process: ["apps/server/src/open.ts", "packages/statusline/src/acl.ts"],
};

/** Browser and Node network APIs, and where code may use them. */
const NETWORK_CALLS: readonly [RegExp, readonly string[]][] = [
	// Nowhere: with Node's proxy support on, fetch sends even requests for
	// 127.0.0.1 to the proxy.
	[/\bfetch\s*\(/, []],
	// Only the page's own server: `/api/events`.
	[/\bnew\s+EventSource\s*\(/, ["apps/web/src/stream.ts"]],
	[/\bXMLHttpRequest\b/, []],
	[/\bWebSocket\b/, []],
	[/\bsendBeacon\b/, []],
	[/\bimport\s*\(/, []],
	[/\brequire\s*\(/, []],
];

describe("no network code beyond the allowed places", () => {
	it("imports network modules only where allowed (type imports aside)", async () => {
		const found: Record<string, string[]> = {};
		for (const file of await sourceFiles()) {
			const text = await readFile(join(REPO, file), "utf8");
			// `import … from "x"`, `export … from "x"` and `import "x"`.
			const imports = text.matchAll(
				/\b(import|export)\s+(type\s+)?(?:[^;]*?\bfrom\s*)?["'](?:node:)?([\w/]+)["']/g,
			);
			for (const [, , typeOnly, path = ""] of imports) {
				// `dns/promises` counts as `dns`.
				const module = path.split("/")[0] ?? "";
				if (typeOnly === undefined && module in NETWORK_MODULES) {
					found[module] = [...(found[module] ?? []), file];
				}
			}
		}
		for (const [module, allowed] of Object.entries(NETWORK_MODULES)) {
			expect(found[module] ?? [], module).toEqual(allowed);
		}
	});

	it("calls network APIs only where allowed", async () => {
		const files = await sourceFiles();
		expect(files.length).toBeGreaterThan(20);
		for (const [pattern, allowed] of NETWORK_CALLS) {
			const found: string[] = [];
			for (const file of files) {
				if (pattern.test(await readFile(join(REPO, file), "utf8"))) {
					found.push(file);
				}
			}
			expect(found, String(pattern)).toEqual(allowed);
		}
	});

	it("loads the page's scripts from the page's own server", async () => {
		for (const page of ["index.html", "gallery.html"]) {
			const html = await readFile(join(REPO, "apps/web", page), "utf8");
			expect(html, page).not.toMatch(/\b(src|href)\s*=\s*"(?!\/)/i);
		}
	});
});

/** Attributes that make a browser load, send to, or go to a URL. */
const URL_ATTRIBUTE = "\\b(src|srcset|href|poster|data|action|formaction)\\s*=";

describe("the product page loads nothing from other sites", () => {
	it("loads its files from its own site; only links go elsewhere", async () => {
		const html = await readFile(join(REPO, "apps/site/index.html"), "utf8");
		// Every URL attribute is double-quoted, so the checks below see them all.
		expect(html).not.toMatch(new RegExp(`${URL_ATTRIBUTE}\\s*[^"\\s]`, "i"));
		const loads: string[] = [];
		const links: string[] = [];
		for (const [, tag = "", attributes = ""] of html.matchAll(
			/<([a-z][\w-]*)\b([^>]*)>/gi,
		)) {
			for (const [, name = "", url = ""] of attributes.matchAll(
				new RegExp(`${URL_ATTRIBUTE}\\s*"([^"]*)"`, "gi"),
			)) {
				const isLink =
					tag.toLowerCase() === "a" && name.toLowerCase() === "href";
				(isLink ? links : loads).push(url);
			}
		}
		// The favicon, the font preload and the stylesheet, at least.
		expect(loads.length).toBeGreaterThanOrEqual(3);
		for (const url of loads) expect(url).toMatch(/^\/(?!\/)/);
		// A link loads nothing until it's followed: this site, or the repo.
		expect(links.length).toBeGreaterThan(0);
		for (const url of links) {
			expect(url).toMatch(
				/^(#|\/(?!\/)|https:\/\/github\.com\/elibattistoni\/hourglass$)/,
			);
		}
		// And the browser enforces it.
		expect(html).toMatch(
			/Content-Security-Policy"\s+content="default-src 'self';/,
		);
	});

	it("loads the stylesheet's fonts and images from its own site", async () => {
		const css = await readFile(join(REPO, "apps/site/src/styles.css"), "utf8");
		expect(css).not.toMatch(/@import/i);
		const urls = [...css.matchAll(/\burl\(\s*["']?([^"')]*)/gi)].map(
			([, url = ""]) => url,
		);
		expect(urls.length).toBeGreaterThan(0);
		for (const url of urls) expect(url).toMatch(/^\/(?!\/)/);
	});
});
