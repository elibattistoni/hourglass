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
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { nodeFiles } from "@ai-usage-monitor/core/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RunningServer, startServer } from "../src/server.js";
import { type UsagePayload, usageReader } from "../src/usage.js";
import { openEvents, request, within } from "./helpers.js";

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

	return { claudeProjectsDir, codexHome, snapshotDir };
}

/** Starts the server as `main.ts` does, on the sources under `root`. */
async function startOnSources(log: (message: string) => void) {
	const now = Math.floor(Date.now() / 1000);
	const dirs = await writeSources(now);
	const readUsage = usageReader({ files: nodeFiles, ...dirs });
	server = await startServer({
		port: 0,
		readUsage: () => readUsage(Math.floor(Date.now() / 1000)),
		webRoot: null,
		watchTargets: [
			{ path: dirs.snapshotDir, recursive: false },
			{ path: join(dirs.codexHome, "sessions"), recursive: true },
		],
		log,
	});
	return server;
}

/** Fails unless the payload really holds the numbers read from the logs. */
function expectParsed(payload: UsagePayload) {
	const { claude, codex } = payload.tools;
	expect(claude.usage.state).toBe("ok");
	expect(codex.usage.state).toBe("ok");
	expect(claude.tokens?.map((row) => row.model)).toEqual(["claude-opus-5-5"]);
	expect(codex.tokens?.map((row) => row.model)).toEqual(["gpt-6.2-sol"]);
}

describe("conversation content never leaves the logs", () => {
	it("is not in /api/usage, the live updates, the log, stdout or stderr", async () => {
		const logged: string[] = [];
		const written: string[] = [];
		const capture = (chunk: unknown) => {
			written.push(String(chunk));
			return true;
		};
		vi.spyOn(process.stdout, "write").mockImplementation(capture);
		vi.spyOn(process.stderr, "write").mockImplementation(capture);

		const running = await startOnSources((message) => logged.push(message));

		const usage = await request(running.port, "/api/usage");
		expect(usage.status).toBe(200);
		expectParsed(JSON.parse(usage.body) as UsagePayload);
		expect(usage.body).not.toMatch(LEAK);

		const events = await openEvents(running.port);
		try {
			const update = await within(events.next(), 5000);
			expectParsed(update as UsagePayload);
			expect(JSON.stringify(update)).not.toMatch(LEAK);
		} finally {
			events.close();
		}

		expect(logged.join("\n")).not.toMatch(LEAK);
		expect(written.join("")).not.toMatch(LEAK);
	});
});

describe("no network calls", () => {
	it("connects to nothing but itself while reading and serving", async () => {
		// Every outgoing TCP connection in this process: the test's own
		// requests to the server, and anything the server or readers start.
		const targets: string[] = [];
		const onSocket = (message: unknown) => {
			const { socket } = message as { socket: Socket };
			socket.on("connectionAttempt", (ip: string) => targets.push(ip));
			socket.on("lookup", (_error: unknown, address: string) =>
				targets.push(`lookup ${address}`),
			);
		};
		dc.subscribe("net.client.socket", onSocket);
		try {
			const running = await startOnSources(() => {});
			expect(running.address).toBe("127.0.0.1");
			await request(running.port, "/api/usage");
			const events = await openEvents(running.port);
			try {
				await within(events.next(), 5000);
			} finally {
				events.close();
			}
		} finally {
			dc.unsubscribe("net.client.socket", onSocket);
		}
		// The test's own two connections are seen, so nothing was missed.
		expect(targets.length).toBeGreaterThanOrEqual(2);
		expect(new Set(targets)).toEqual(new Set(["127.0.0.1"]));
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
			const imports = text.matchAll(
				/\b(import|export)\s+(type\s+)?[^;]*?\bfrom\s+"(?:node:)?([\w/]+)"/g,
			);
			for (const [, , typeOnly, module = ""] of imports) {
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
