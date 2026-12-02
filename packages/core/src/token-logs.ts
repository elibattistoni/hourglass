/**
 * Token entries from Claude Code's and Codex's session logs. Both formats are
 * undocumented (verified with Claude Code 2026-12 and codex-cli 0.172.0), so
 * every field is checked and anything unexpected is skipped. Only the model
 * name, token counts, timestamps and reply ids are read.
 */
import { isObject, type Json, trimSlash } from "./guards.js";
import type { LogSource } from "./log-tail.js";
import { type TokenCounts, type TokenEntry, TokenLogReader } from "./tokens.js";

/**
 * A model name is shown to the user, so accept only a short identifier
 * (e.g. `claude-opus-5-5`, `gpt-6.2-sol`, `us.anthropic.claude-…-v1:0`).
 * This also drops Claude Code's `<synthetic>` placeholder.
 */
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,79}$/;

/** More tokens than any one reply could use: the line is not trusted. */
const MAX_REPLY_COUNT = 1e9;

/**
 * The limit for a session's running total, which grows with every reply
 * (cached input alone adds ~100k per reply), so it can pass
 * {@link MAX_REPLY_COUNT} in a long session.
 */
const MAX_TOTAL_COUNT = Number.MAX_SAFE_INTEGER;

function isCount(value: unknown, limit = MAX_REPLY_COUNT): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= 0 &&
		value <= limit
	);
}

/** A count that may be missing (counts as 0) but, if present, must be valid. */
function optionalCount(value: unknown, limit = MAX_REPLY_COUNT): number | null {
	if (value === undefined || value === null) return 0;
	return isCount(value, limit) ? value : null;
}

/**
 * A reply or session id: printable ASCII without spaces, at most 200
 * characters. Ids are kept in memory to spot repeats, never shown or sent.
 */
const ID_PATTERN = /^[\x21-\x7e]{1,200}$/;

function idOf(value: unknown): string | null {
	return typeof value === "string" && ID_PATTERN.test(value) ? value : null;
}

/** A model name that is safe to show (see {@link MODEL_PATTERN}). */
export function isModelName(value: unknown): value is string {
	return typeof value === "string" && MODEL_PATTERN.test(value);
}

function modelOf(value: unknown): string | null {
	return isModelName(value) ? value : null;
}

/**
 * An ISO 8601 date and time with an explicit offset (`Z` or `±hh:mm`), as
 * both tools write them. Without one, `Date.parse` would guess local time.
 */
const TIMESTAMP_PATTERN =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

/** An ISO timestamp as Unix seconds, or `null`. */
function secondsOf(value: unknown): number | null {
	if (typeof value !== "string" || !TIMESTAMP_PATTERN.test(value)) return null;
	const millis = Date.parse(value);
	return Number.isFinite(millis) ? millis / 1000 : null;
}

function parseJson(line: string): Json | null {
	try {
		const value: unknown = JSON.parse(line);
		return isObject(value) ? value : null;
	} catch {
		return null;
	}
}

/**
 * Claude Code's config folder: `$CLAUDE_CONFIG_DIR` if set, else `~/.claude`.
 * It holds `settings.json` and the session logs (`projects/`).
 */
export function claudeConfigDirFrom(
	env: Readonly<Record<string, string | undefined>>,
	homeDir: string,
): string {
	const fromEnv = env.CLAUDE_CONFIG_DIR;
	return fromEnv !== undefined && fromEnv !== ""
		? trimSlash(fromEnv)
		: `${trimSlash(homeDir)}/.claude`;
}

/** `$CLAUDE_CONFIG_DIR/projects` if set, else `~/.claude/projects`. */
export function claudeProjectsDirFrom(
	env: Readonly<Record<string, string | undefined>>,
	homeDir: string,
): string {
	return `${claudeConfigDirFrom(env, homeDir)}/projects`;
}

/**
 * One Claude Code log line: an `assistant` entry with `message.model` and
 * `message.usage`. Claude Code writes the same reply once per content block,
 * so the entry's key is the message id plus the request id.
 */
export function parseClaudeTokenLine(line: string): TokenEntry | null {
	// Cheap filter first: most lines are never parsed.
	if (!line.includes('"assistant"') || !line.includes('"usage"')) return null;
	const event = parseJson(line);
	if (event === null || event.type !== "assistant") return null;
	const message = event.message;
	if (!isObject(message) || !isObject(message.usage)) return null;
	const model = modelOf(message.model);
	const at = secondsOf(event.timestamp);
	if (model === null || at === null) return null;

	const usage = message.usage;
	const cacheWrite = optionalCount(usage.cache_creation_input_tokens);
	const cacheRead = optionalCount(usage.cache_read_input_tokens);
	if (!isCount(usage.input_tokens) || !isCount(usage.output_tokens)) {
		return null;
	}
	if (cacheWrite === null || cacheRead === null) return null;

	const id = idOf(message.id);
	const requestId = idOf(event.requestId);
	return {
		at,
		model,
		counts: {
			input: usage.input_tokens,
			output: usage.output_tokens,
			cacheWrite,
			cacheRead,
		},
		// A pair, not "id|request": ids may contain any separator.
		key: id === null ? null : JSON.stringify(["claude", id, requestId]),
	};
}

/** Entries in a stretch of a Claude Code log; there is no state between lines. */
export function claudeTokenEntries(text: string): TokenEntry[] {
	const entries: TokenEntry[] = [];
	for (const line of text.split("\n")) {
		const entry = parseClaudeTokenLine(line);
		if (entry !== null) entries.push(entry);
	}
	return entries;
}

/** What earlier lines of one Codex log said. */
export interface CodexTokenState {
	/** Whether the file's first `session_meta` has been read. */
	sawMeta: boolean;
	/** The file's own session, from its first `session_meta`. */
	sessionId: string | null;
	/**
	 * Whether the file is a fork (`forked_from_id` in its first
	 * `session_meta`): it starts with a copy of the parent's history.
	 */
	isFork: boolean;
	/** The model of the current turn, from the last `turn_context`; `null` if unknown. */
	model: string | null;
	/**
	 * Whether the file has had a well-formed record of its own thread. From then
	 * on records are the source and `token_count` events are ignored; older
	 * logs have only the events.
	 */
	hasRecords: boolean;
	/** The running total of the last counted `token_count`, to spot repeats. */
	lastTotal: string | null;
}

export function newCodexTokenState(): CodexTokenState {
	return {
		sawMeta: false,
		sessionId: null,
		isFork: false,
		model: null,
		hasRecords: false,
		lastTotal: null,
	};
}

/** Shown when a Codex log reports tokens before naming a model. */
export const UNKNOWN_MODEL = "unknown";

/**
 * A Codex `*_token_usage` object as counts. Codex's `input_tokens` includes
 * the cached ones, so they are split out to match Claude's counts.
 */
function codexCounts(
	usage: unknown,
	limit = MAX_REPLY_COUNT,
): TokenCounts | null {
	if (!isObject(usage)) return null;
	const { input_tokens, output_tokens } = usage;
	const cached = optionalCount(usage.cached_input_tokens, limit);
	const cacheWrite = optionalCount(usage.cache_write_input_tokens, limit);
	if (!isCount(input_tokens, limit) || !isCount(output_tokens, limit)) {
		return null;
	}
	if (cached === null || cacheWrite === null) return null;
	return {
		input: Math.max(0, input_tokens - cached),
		output: output_tokens,
		cacheWrite,
		cacheRead: Math.min(cached, input_tokens),
	};
}

/**
 * A `token_usage_record` line: one reply's use (`usage`), its
 * `response_id` and the `thread_id` it belongs to, or `null` if malformed.
 */
function parseRecord(
	event: Json,
): { thread: string; at: number; counts: TokenCounts; key: string } | null {
	const payload = event.payload;
	if (!isObject(payload)) return null;
	const thread = idOf(payload.thread_id);
	const responseId = idOf(payload.response_id);
	const at = secondsOf(event.timestamp);
	const counts = codexCounts(payload.usage);
	if (thread === null || responseId === null) return null;
	if (at === null || counts === null) return null;
	return {
		thread,
		at,
		counts,
		key: JSON.stringify(["codex", thread, responseId]),
	};
}

/**
 * A `token_count` event, for logs written before Codex added usage records.
 * It carries the reply's use (`last_token_usage`) and the session's running
 * total (`total_token_usage`); Codex sometimes writes the same event twice,
 * so an event whose running total hasn't changed is a repeat.
 */
function countEntry(event: Json, state: CodexTokenState): TokenEntry | null {
	if (event.type !== "event_msg") return null;
	const payload = event.payload;
	if (!isObject(payload) || payload.type !== "token_count") return null;
	const info = payload.info;
	if (!isObject(info)) return null;
	const at = secondsOf(event.timestamp);
	const counts = codexCounts(info.last_token_usage);
	const total = codexCounts(info.total_token_usage, MAX_TOTAL_COUNT);
	if (at === null || counts === null || total === null) return null;
	const totalKey = JSON.stringify(total);
	if (totalKey === state.lastTotal) return null;
	state.lastTotal = totalKey;
	return { at, model: state.model ?? UNKNOWN_MODEL, counts, key: null };
}

/**
 * Entries in a stretch of a Codex log. The first `session_meta` names the
 * file's own session; a `turn_context` sets the model for the lines after
 * it. Each reply's use comes from its `token_usage_record` (codex-cli
 * 0.172.0 writes one per reply, before the `token_count` event), counted
 * only for the file's own thread. Logs without records use `token_count`
 * events instead.
 *
 * A forked session's file repeats the parent's history, token events
 * included, with new timestamps (codex-rs `ForkPersistence::Copied`,
 * rust-v0.172.0), which would count twice. So a record of another thread
 * isn't counted, and a fork counts no `token_count` events at all: copied
 * ones can't be told apart from its own.
 */
export function codexTokenEntries(
	text: string,
	state: CodexTokenState,
): TokenEntry[] {
	const entries: TokenEntry[] = [];
	for (const line of text.split("\n")) {
		// Cheap filter first: most lines are conversation content.
		if (
			!line.includes('"token_usage_record"') &&
			!line.includes('"token_count"') &&
			!line.includes('"turn_context"') &&
			!line.includes('"session_meta"')
		) {
			continue;
		}
		const event = parseJson(line);
		if (event === null) continue;
		if (event.type === "session_meta") {
			// Only the first, even if malformed: a fork's copied history can
			// hold the parent's, which must never become the owner.
			if (!state.sawMeta) {
				state.sawMeta = true;
				const payload = isObject(event.payload) ? event.payload : {};
				state.sessionId = idOf(payload.id);
				const parent = payload.forked_from_id;
				state.isFork = parent !== undefined && parent !== null;
			}
		} else if (event.type === "turn_context") {
			if (isObject(event.payload)) {
				// A model name that can't be shown makes the turn's model unknown,
				// rather than counting it under the previous turn's model.
				state.model = modelOf(event.payload.model);
			}
		} else if (event.type === "token_usage_record") {
			const record = parseRecord(event);
			if (record === null || record.thread !== state.sessionId) continue;
			state.hasRecords = true;
			entries.push({
				at: record.at,
				model: state.model ?? UNKNOWN_MODEL,
				counts: record.counts,
				key: record.key,
			});
		} else if (!state.hasRecords && !state.isFork) {
			const entry = countEntry(event, state);
			if (entry !== null) entries.push(entry);
		}
	}
	return entries;
}

/** A reader for Claude Code's logs (`claudeProjectsDirFrom`, recursively). */
export function claudeTokenReader(files: LogSource): TokenLogReader<null> {
	return new TokenLogReader(files, claudeTokenEntries, () => null);
}

/** A reader for Codex's logs (`codexLogDirs`). */
export function codexTokenReader(
	files: LogSource,
): TokenLogReader<CodexTokenState> {
	return new TokenLogReader(files, codexTokenEntries, newCodexTokenState);
}

/** Folders under `$CODEX_HOME` that hold session logs, active and archived. */
export function codexLogDirs(codexHome: string): string[] {
	const home = trimSlash(codexHome);
	return [`${home}/sessions`, `${home}/archived_sessions`];
}
