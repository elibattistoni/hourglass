import { describe, expect, it } from "vitest";
import {
	claudeConfigDirFrom,
	claudeProjectsDirFrom,
	claudeTokenEntries,
	codexLogDirs,
	codexTokenEntries,
	newCodexTokenState,
	parseClaudeTokenLine,
	UNKNOWN_MODEL,
} from "../src/index.js";

const AT = "2026-12-01T10:00:00.000Z";
const AT_SECONDS = Date.parse(AT) / 1000;

/** A Claude Code assistant line with optional overrides. */
function claudeLine(
	usage: Record<string, unknown> = {},
	message: Record<string, unknown> = {},
	event: Record<string, unknown> = {},
): string {
	return JSON.stringify({
		type: "assistant",
		timestamp: AT,
		requestId: "req_1",
		...event,
		message: {
			id: "msg_1",
			model: "claude-opus-5-5",
			content: [{ type: "text", text: "secret prompt text" }],
			...message,
			usage: {
				input_tokens: 3,
				output_tokens: 200,
				cache_creation_input_tokens: 1000,
				cache_read_input_tokens: 5000,
				...usage,
			},
		},
	});
}

describe("parseClaudeTokenLine", () => {
	it("reads model, counts, time and the reply's key", () => {
		expect(parseClaudeTokenLine(claudeLine())).toEqual({
			at: AT_SECONDS,
			model: "claude-opus-5-5",
			counts: { input: 3, output: 200, cacheWrite: 1000, cacheRead: 5000 },
			key: JSON.stringify(["claude", "msg_1", "req_1"]),
		});
	});

	it("keeps no content from the line", () => {
		const entry = parseClaudeTokenLine(claudeLine());
		expect(JSON.stringify(entry)).not.toContain("secret");
	});

	it("counts missing cache fields as 0", () => {
		const line = claudeLine({
			cache_creation_input_tokens: undefined,
			cache_read_input_tokens: null,
		});
		expect(parseClaudeTokenLine(line)?.counts).toEqual({
			input: 3,
			output: 200,
			cacheWrite: 0,
			cacheRead: 0,
		});
	});

	it("has no key without a message id, and a key without a request id", () => {
		expect(parseClaudeTokenLine(claudeLine({}, { id: undefined }))?.key).toBe(
			null,
		);
		expect(
			parseClaudeTokenLine(claudeLine({}, {}, { requestId: undefined }))?.key,
		).toBe(JSON.stringify(["claude", "msg_1", null]));
	});

	it.each([
		["a user line", claudeLine({}, {}, { type: "user" })],
		[
			"Claude Code's <synthetic> model",
			claudeLine({}, { model: "<synthetic>" }),
		],
		["a missing model", claudeLine({}, { model: undefined })],
		["a model name with spaces", claudeLine({}, { model: "evil model" })],
		["a too long model name", claudeLine({}, { model: "m".repeat(81) })],
		["a bad timestamp", claudeLine({}, {}, { timestamp: "yesterday" })],
		["a missing timestamp", claudeLine({}, {}, { timestamp: undefined })],
		["missing input tokens", claudeLine({ input_tokens: undefined })],
		["missing output tokens", claudeLine({ output_tokens: undefined })],
		["negative counts", claudeLine({ output_tokens: -1 })],
		["fractional counts", claudeLine({ output_tokens: 1.5 })],
		["counts as strings", claudeLine({ output_tokens: "200" })],
		["absurd counts", claudeLine({ output_tokens: 1e12 })],
		["a bad cache count", claudeLine({ cache_read_input_tokens: -5 })],
		[
			"usage that isn't an object",
			claudeLine().replace(/"usage":\{[^}]*\}/, '"usage":5'),
		],
		["malformed JSON", `${claudeLine().slice(0, -2)}`],
		["an array", `[${claudeLine()}]`],
	])("skips %s", (_, line) => {
		expect(parseClaudeTokenLine(line)).toBeNull();
	});

	it("reads every usable line of a stretch of log", () => {
		const text = [
			claudeLine(),
			"",
			"not json",
			claudeLine({}, { id: "msg_2", model: "claude-haiku-5-5" }),
			"",
		].join("\n");
		expect(claudeTokenEntries(text).map((e) => e.model)).toEqual([
			"claude-opus-5-5",
			"claude-haiku-5-5",
		]);
	});
});

describe("claudeConfigDirFrom", () => {
	it("uses CLAUDE_CONFIG_DIR when set, without a trailing slash", () => {
		expect(claudeConfigDirFrom({ CLAUDE_CONFIG_DIR: "/cfg/" }, "/home/u")).toBe(
			"/cfg",
		);
	});
	it("falls back to ~/.claude when unset or empty", () => {
		expect(claudeConfigDirFrom({}, "/home/u/")).toBe("/home/u/.claude");
		expect(claudeConfigDirFrom({ CLAUDE_CONFIG_DIR: "" }, "/home/u")).toBe(
			"/home/u/.claude",
		);
	});
});

describe("claudeProjectsDirFrom", () => {
	it("uses CLAUDE_CONFIG_DIR when set", () => {
		expect(
			claudeProjectsDirFrom({ CLAUDE_CONFIG_DIR: "/cfg/" }, "/home/u"),
		).toBe("/cfg/projects");
	});
	it("falls back to ~/.claude when unset or empty", () => {
		expect(claudeProjectsDirFrom({}, "/home/u/")).toBe(
			"/home/u/.claude/projects",
		);
		expect(claudeProjectsDirFrom({ CLAUDE_CONFIG_DIR: "" }, "/home/u")).toBe(
			"/home/u/.claude/projects",
		);
	});
});

function turnContext(model: unknown): string {
	return JSON.stringify({
		timestamp: AT,
		type: "turn_context",
		payload: { model, user_instructions: "secret instructions" },
	});
}

interface Usage {
	input_tokens?: unknown;
	cached_input_tokens?: unknown;
	cache_write_input_tokens?: unknown;
	output_tokens?: unknown;
}

/** A Codex token_count line: this reply's use and the session's total. */
function tokenCount(
	last: Usage,
	total: Usage,
	event: Record<string, unknown> = {},
): string {
	return JSON.stringify({
		timestamp: AT,
		type: "event_msg",
		...event,
		payload: {
			type: "token_count",
			info: { last_token_usage: last, total_token_usage: total },
			rate_limits: null,
		},
	});
}

const REPLY_1: Usage = {
	input_tokens: 1000,
	cached_input_tokens: 800,
	cache_write_input_tokens: 0,
	output_tokens: 50,
};
const TOTAL_1: Usage = REPLY_1;
const REPLY_2: Usage = {
	input_tokens: 1100,
	cached_input_tokens: 1000,
	output_tokens: 20,
};
const TOTAL_2: Usage = {
	input_tokens: 2100,
	cached_input_tokens: 1800,
	output_tokens: 70,
};

describe("codexTokenEntries", () => {
	it("splits cached input out of Codex's input count", () => {
		const entries = codexTokenEntries(
			[turnContext("gpt-6.2-sol"), tokenCount(REPLY_1, TOTAL_1)].join("\n"),
			newCodexTokenState(),
		);
		expect(entries).toEqual([
			{
				at: AT_SECONDS,
				model: "gpt-6.2-sol",
				counts: { input: 200, output: 50, cacheWrite: 0, cacheRead: 800 },
				key: null,
			},
		]);
	});

	it("skips an event repeated with the same running total", () => {
		const text = [
			turnContext("gpt-6.2-sol"),
			tokenCount(REPLY_1, TOTAL_1),
			tokenCount(REPLY_1, TOTAL_1),
			tokenCount(REPLY_2, TOTAL_2),
		].join("\n");
		const entries = codexTokenEntries(text, newCodexTokenState());
		expect(entries.map((e) => e.counts.output)).toEqual([50, 20]);
	});

	it("gives each reply the model of its turn", () => {
		const text = [
			tokenCount(REPLY_1, TOTAL_1),
			turnContext("gpt-6.2-sol"),
			tokenCount(REPLY_2, TOTAL_2),
			turnContext("gpt-6.2-astra"),
			tokenCount(REPLY_1, { ...TOTAL_2, output_tokens: 120 }),
		].join("\n");
		const entries = codexTokenEntries(text, newCodexTokenState());
		expect(entries.map((e) => e.model)).toEqual([
			UNKNOWN_MODEL,
			"gpt-6.2-sol",
			"gpt-6.2-astra",
		]);
	});

	it("counts a turn whose model can't be shown as unknown", () => {
		const text = [
			turnContext("gpt-6.2-sol"),
			tokenCount(REPLY_1, TOTAL_1),
			turnContext("not a model!"),
			tokenCount(REPLY_2, TOTAL_2),
		].join("\n");
		const entries = codexTokenEntries(text, newCodexTokenState());
		expect(entries.map((e) => e.model)).toEqual(["gpt-6.2-sol", UNKNOWN_MODEL]);
	});

	it("carries the model and the last total from one call to the next", () => {
		const state = newCodexTokenState();
		codexTokenEntries(
			[turnContext("gpt-6.2-sol"), tokenCount(REPLY_1, TOTAL_1)].join("\n"),
			state,
		);
		const repeat = codexTokenEntries(tokenCount(REPLY_1, TOTAL_1), state);
		const next = codexTokenEntries(tokenCount(REPLY_2, TOTAL_2), state);
		expect(repeat).toEqual([]);
		expect(next.map((e) => e.model)).toEqual(["gpt-6.2-sol"]);
	});

	it.each([
		[
			"no info",
			JSON.stringify({
				timestamp: AT,
				type: "event_msg",
				payload: { type: "token_count", info: null },
			}),
		],
		["a bad timestamp", tokenCount(REPLY_1, TOTAL_1, { timestamp: 5 })],
		[
			"another event type",
			tokenCount(REPLY_1, TOTAL_1, { type: "response_item" }),
		],
		["a missing reply count", tokenCount({}, TOTAL_1)],
		["a missing running total", tokenCount(REPLY_1, {})],
		["negative counts", tokenCount({ ...REPLY_1, output_tokens: -1 }, TOTAL_1)],
		[
			"a bad cached count",
			tokenCount({ ...REPLY_1, cached_input_tokens: "8" }, TOTAL_1),
		],
		["malformed JSON", tokenCount(REPLY_1, TOTAL_1).slice(0, -1)],
	])("skips an event with %s", (_, line) => {
		expect(codexTokenEntries(line, newCodexTokenState())).toEqual([]);
	});

	it("never counts more cached tokens than input tokens", () => {
		const [entry] = codexTokenEntries(
			tokenCount(
				{ input_tokens: 10, cached_input_tokens: 50, output_tokens: 1 },
				TOTAL_1,
			),
			newCodexTokenState(),
		);
		expect(entry?.counts).toEqual({
			input: 0,
			output: 1,
			cacheWrite: 0,
			cacheRead: 10,
		});
	});
});

describe("codexLogDirs", () => {
	it("lists active and archived sessions", () => {
		expect(codexLogDirs("/home/u/.codex/")).toEqual([
			"/home/u/.codex/sessions",
			"/home/u/.codex/archived_sessions",
		]);
	});
});

describe("Claude ids and timestamps", () => {
	it("gives no key for an id that is too long or has spaces", () => {
		expect(
			parseClaudeTokenLine(claudeLine({}, { id: "m".repeat(201) }))?.key,
		).toBeNull();
		expect(
			parseClaudeTokenLine(claudeLine({}, { id: "my secret id" }))?.key,
		).toBeNull();
		expect(
			parseClaudeTokenLine(claudeLine({}, {}, { requestId: "r".repeat(201) }))
				?.key,
		).toBe(JSON.stringify(["claude", "msg_1", null]));
	});

	it("accepts an explicit offset and rejects a timestamp without one", () => {
		expect(
			parseClaudeTokenLine(
				claudeLine({}, {}, { timestamp: "2026-12-01T11:00:00+01:00" }),
			)?.at,
		).toBe(AT_SECONDS);
		expect(
			parseClaudeTokenLine(
				claudeLine({}, {}, { timestamp: "2026-12-01T10:00:00" }),
			),
		).toBeNull();
		expect(
			parseClaudeTokenLine(
				claudeLine({}, {}, { timestamp: "Tue, 01 Dec 2026 10:00:00 GMT" }),
			),
		).toBeNull();
	});
});

const SESSION = "01a2337e-aaaa-7000-8000-000000000001";
const PARENT = "01a23300-bbbb-7000-8000-000000000002";

function sessionMeta(id: string, extra: Record<string, unknown> = {}): string {
	return JSON.stringify({
		timestamp: AT,
		type: "session_meta",
		payload: { id, base_instructions: "secret", ...extra },
	});
}

/** A token_usage_record line, as codex-cli 0.172.0 writes one per reply. */
function record(
	responseId: string,
	usage: Usage,
	thread = SESSION,
	timestamp = AT,
	session = thread,
): string {
	return JSON.stringify({
		timestamp,
		type: "token_usage_record",
		payload: {
			thread_id: thread,
			session_id: session,
			response_id: responseId,
			usage,
			thread_token_usage: usage,
		},
	});
}

describe("codexTokenEntries with usage records", () => {
	it("counts each record of the file's own session, keyed by response id", () => {
		const text = [
			sessionMeta(SESSION),
			turnContext("gpt-6.2-sol"),
			record("resp_1", REPLY_1),
			tokenCount(REPLY_1, TOTAL_1),
			record("resp_2", REPLY_2),
			tokenCount(REPLY_2, TOTAL_2),
		].join("\n");
		expect(codexTokenEntries(text, newCodexTokenState())).toEqual([
			{
				at: AT_SECONDS,
				model: "gpt-6.2-sol",
				counts: { input: 200, output: 50, cacheWrite: 0, cacheRead: 800 },
				key: JSON.stringify(["codex", SESSION, "resp_1"]),
			},
			{
				at: AT_SECONDS,
				model: "gpt-6.2-sol",
				counts: { input: 100, output: 20, cacheWrite: 0, cacheRead: 1000 },
				key: JSON.stringify(["codex", SESSION, "resp_2"]),
			},
		]);
	});

	it("skips the parent's history copied into a forked session", () => {
		// Codex writes the child's session_meta, then the parent's history again
		// with new timestamps, then the child's own turns (codex-rs
		// core/src/session/mod.rs, ForkPersistence::Copied, rust-v0.172.0).
		const now = "2026-12-01T18:00:00.000Z";
		const text = [
			sessionMeta(SESSION, { forked_from_id: PARENT }),
			sessionMeta(PARENT),
			turnContext("gpt-6.2-sol"),
			record("resp_p1", REPLY_1, PARENT, now),
			tokenCount(REPLY_1, TOTAL_1, { timestamp: now }),
			record("resp_p2", REPLY_2, PARENT, now),
			tokenCount(REPLY_2, TOTAL_2, { timestamp: now }),
			turnContext("gpt-6.2-astra"),
			record("resp_c1", { input_tokens: 9, output_tokens: 3 }, SESSION, now),
			tokenCount(
				{ input_tokens: 9, output_tokens: 3 },
				{ ...TOTAL_2, output_tokens: 73 },
				{ timestamp: now },
			),
		].join("\n");
		const entries = codexTokenEntries(text, newCodexTokenState());
		expect(entries.map((e) => [e.model, e.key, e.counts.output])).toEqual([
			["gpt-6.2-astra", JSON.stringify(["codex", SESSION, "resp_c1"]), 3],
		]);
	});

	it("counts nothing from records before the file names its session", () => {
		expect(
			codexTokenEntries(record("resp_1", REPLY_1), newCodexTokenState()),
		).toEqual([]);
	});

	it("ignores token_count events once the file has records", () => {
		const state = newCodexTokenState();
		codexTokenEntries(
			[sessionMeta(SESSION), record("resp_1", REPLY_1)].join("\n"),
			state,
		);
		expect(codexTokenEntries(tokenCount(REPLY_2, TOTAL_2), state)).toEqual([]);
	});

	it.each([
		["a missing response id", record("", REPLY_1)],
		["a response id with spaces", record("resp 1", REPLY_1)],
		["bad counts", record("resp_1", { ...REPLY_1, output_tokens: -1 })],
		[
			"a timestamp without offset",
			record("resp_1", REPLY_1, SESSION, "2026-12-01T10:00:00"),
		],
	])("skips a record with %s", (_, line) => {
		const text = [sessionMeta(SESSION), line].join("\n");
		expect(codexTokenEntries(text, newCodexTokenState())).toEqual([]);
	});
});

describe("codexTokenEntries running totals", () => {
	it("keeps counting after the running total passes the per-reply limit", () => {
		const bigTotal = (output: number) => ({
			input_tokens: 2e9,
			cached_input_tokens: 1.9e9,
			output_tokens: output,
		});
		const text = [
			tokenCount(REPLY_1, bigTotal(100)),
			tokenCount(REPLY_2, bigTotal(120)),
		].join("\n");
		const entries = codexTokenEntries(text, newCodexTokenState());
		expect(entries.map((e) => e.counts.output)).toEqual([50, 20]);
	});
});

describe("codexTokenEntries: forks, upgrades and ownership", () => {
	const outputs = (text: string, state = newCodexTokenState()) =>
		codexTokenEntries(text, state).map((e) => e.counts.output);

	it("counts only a fork's own records, never copied token_count events", () => {
		// A fork of a session from before usage records: the copied history has
		// only token_count events, with new timestamps.
		const text = [
			sessionMeta(SESSION, { forked_from_id: PARENT }),
			turnContext("gpt-6.2-sol"),
			tokenCount(REPLY_1, TOTAL_1),
			tokenCount(REPLY_2, TOTAL_2),
			record("resp_c1", { input_tokens: 9, output_tokens: 3 }),
		].join("\n");
		expect(outputs(text)).toEqual([3]);
	});

	it("keeps the old-format beginning of a session upgraded midway, across reads", () => {
		const state = newCodexTokenState();
		const first = outputs(
			[
				sessionMeta(SESSION),
				turnContext("gpt-6.2-sol"),
				tokenCount(REPLY_1, TOTAL_1),
			].join("\n"),
			state,
		);
		const second = outputs(
			[record("resp_2", REPLY_2), tokenCount(REPLY_2, TOTAL_2)].join("\n"),
			state,
		);
		expect([first, second]).toEqual([[50], [20]]);
	});

	it("doesn't switch to records on a malformed record", () => {
		const text = [
			sessionMeta(SESSION),
			record("", REPLY_1),
			tokenCount(REPLY_2, TOTAL_2),
		].join("\n");
		expect(outputs(text)).toEqual([20]);
	});

	it("takes only the first session_meta as the owner, even when its id is unusable", () => {
		const text = [
			sessionMeta("bad id"),
			sessionMeta(SESSION),
			record("resp_1", REPLY_1),
		].join("\n");
		expect(outputs(text)).toEqual([]);
	});

	it("counts a subagent's records by thread, not by its parent's session_id", () => {
		const text = [
			sessionMeta(SESSION),
			record("resp_1", REPLY_1, SESSION, AT, PARENT),
		].join("\n");
		expect(outputs(text)).toEqual([50]);
	});

	it("keys records by thread and response id, and Claude replies by an id pair", () => {
		const a = codexTokenEntries(
			[sessionMeta(SESSION), record("resp_1", REPLY_1)].join("\n"),
			newCodexTokenState(),
		);
		const b = codexTokenEntries(
			[sessionMeta(PARENT), record("resp_1", REPLY_1, PARENT)].join("\n"),
			newCodexTokenState(),
		);
		expect(a[0]?.key).not.toBe(b[0]?.key);
		const c = parseClaudeTokenLine(
			claudeLine({}, { id: "a|b" }, { requestId: "c" }),
		);
		const d = parseClaudeTokenLine(
			claudeLine({}, { id: "a" }, { requestId: "b|c" }),
		);
		expect(c?.key).not.toBe(d?.key);
	});
});

describe("codexTokenEntries: ownership edge cases", () => {
	const outputs = (text: string) =>
		codexTokenEntries(text, newCodexTokenState()).map((e) => e.counts.output);

	it("switches to records only on a record of its own thread", () => {
		const text = [
			sessionMeta(SESSION),
			record("resp_x", REPLY_1, PARENT),
			tokenCount(REPLY_2, TOTAL_2),
		].join("\n");
		expect(outputs(text)).toEqual([20]);
	});

	it("never lets a later header own the file, even after a malformed first one", () => {
		const text = [
			JSON.stringify({
				timestamp: AT,
				type: "session_meta",
				payload: "broken",
			}),
			sessionMeta(PARENT),
			record("resp_p1", REPLY_1, PARENT),
		].join("\n");
		expect(outputs(text)).toEqual([]);
	});
});
