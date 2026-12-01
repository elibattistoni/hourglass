/**
 * Token entries from Claude Code's and Codex's session logs. Both formats are
 * undocumented (verified with Claude Code 2026-12 and codex-cli 0.172.0), so
 * every field is checked and anything unexpected is skipped. Only the model
 * name, token counts, timestamps and reply ids are read.
 */
import { isObject, type Json, trimSlash } from "./guards.js";
import {
	type LogSource,
	type TokenCounts,
	type TokenEntry,
	TokenLogReader,
} from "./tokens.js";

/**
 * A model name is shown to the user, so accept only a short identifier
 * (e.g. `claude-opus-5-5`, `gpt-6.2-sol`, `us.anthropic.claude-…-v1:0`).
 * This also drops Claude Code's `<synthetic>` placeholder.
 */
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,79}$/;

/** More tokens than any one reply could use: the line is not trusted. */
const MAX_COUNT = 1e9;

function isCount(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= 0 &&
		value <= MAX_COUNT
	);
}

/** A count that may be missing (counts as 0) but, if present, must be valid. */
function optionalCount(value: unknown): number | null {
	if (value === undefined || value === null) return 0;
	return isCount(value) ? value : null;
}

/** A model name that is safe to show (see {@link MODEL_PATTERN}). */
export function isModelName(value: unknown): value is string {
	return typeof value === "string" && MODEL_PATTERN.test(value);
}

function modelOf(value: unknown): string | null {
	return isModelName(value) ? value : null;
}

/** An ISO timestamp as Unix seconds, or `null`. */
function secondsOf(value: unknown): number | null {
	if (typeof value !== "string") return null;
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

/** `$CLAUDE_CONFIG_DIR/projects` if set, else `~/.claude/projects`. */
export function claudeProjectsDirFrom(
	env: Readonly<Record<string, string | undefined>>,
	homeDir: string,
): string {
	const fromEnv = env.CLAUDE_CONFIG_DIR;
	const configDir =
		fromEnv !== undefined && fromEnv !== ""
			? trimSlash(fromEnv)
			: `${trimSlash(homeDir)}/.claude`;
	return `${configDir}/projects`;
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

	const id = typeof message.id === "string" ? message.id : null;
	const requestId =
		typeof event.requestId === "string" ? event.requestId : null;
	return {
		at,
		model,
		counts: {
			input: usage.input_tokens,
			output: usage.output_tokens,
			cacheWrite,
			cacheRead,
		},
		key: id === null ? null : `${id}|${requestId ?? ""}`,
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
	/** The model of the current turn, from the last `turn_context`; `null` if unknown. */
	model: string | null;
	/** The running total of the last counted event, to spot repeats. */
	lastTotal: string | null;
}

export function newCodexTokenState(): CodexTokenState {
	return { model: null, lastTotal: null };
}

/** Shown when a Codex log reports tokens before naming a model. */
export const UNKNOWN_MODEL = "unknown";

/**
 * A Codex `*_token_usage` object as counts. Codex's `input_tokens` includes
 * the cached ones, so they are split out to match Claude's counts.
 */
function codexCounts(usage: unknown): TokenCounts | null {
	if (!isObject(usage)) return null;
	const { input_tokens, output_tokens } = usage;
	const cached = optionalCount(usage.cached_input_tokens);
	const cacheWrite = optionalCount(usage.cache_write_input_tokens);
	if (!isCount(input_tokens) || !isCount(output_tokens)) return null;
	if (cached === null || cacheWrite === null) return null;
	return {
		input: Math.max(0, input_tokens - cached),
		output: output_tokens,
		cacheWrite,
		cacheRead: Math.min(cached, input_tokens),
	};
}

/**
 * Entries in a stretch of a Codex log. A `turn_context` line sets the model
 * for the lines after it. Each `token_count` event carries the reply's use
 * (`last_token_usage`) and the session's running total
 * (`total_token_usage`); Codex sometimes writes the same event twice, so an
 * event whose running total hasn't changed is a repeat and is skipped.
 */
export function codexTokenEntries(
	text: string,
	state: CodexTokenState,
): TokenEntry[] {
	const entries: TokenEntry[] = [];
	for (const line of text.split("\n")) {
		if (line.includes('"turn_context"')) {
			const event = parseJson(line);
			if (event?.type === "turn_context" && isObject(event.payload)) {
				// A model name that can't be shown makes the turn's model unknown,
				// rather than counting it under the previous turn's model.
				state.model = modelOf(event.payload.model);
			}
			continue;
		}
		if (!line.includes('"token_count"')) continue;
		const event = parseJson(line);
		if (event === null || event.type !== "event_msg") continue;
		const payload = event.payload;
		if (!isObject(payload) || payload.type !== "token_count") continue;
		const info = payload.info;
		if (!isObject(info)) continue;
		const at = secondsOf(event.timestamp);
		const counts = codexCounts(info.last_token_usage);
		const total = codexCounts(info.total_token_usage);
		if (at === null || counts === null || total === null) continue;
		const totalKey = JSON.stringify(total);
		if (totalKey === state.lastTotal) continue;
		state.lastTotal = totalKey;
		entries.push({
			at,
			model: state.model ?? UNKNOWN_MODEL,
			counts,
			key: null,
		});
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
