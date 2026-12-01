/**
 * Tokens by model, today and this week, from the tools' session logs.
 *
 * Each log line that reports a reply's token use becomes a {@link TokenEntry};
 * {@link tokensByModel} sums them per model. Only model names, numbers and
 * timestamps are read: the logs also hold prompts and code, which are never
 * kept. No cost estimates.
 */
import type { FileSource } from "./files.js";
import { trimSlash } from "./guards.js";
import { CLOCK_SKEW_TOLERANCE_SECONDS } from "./model.js";

/** Token counts of one reply or a sum of replies. */
export interface TokenCounts {
	/** Input tokens not read from the cache. */
	input: number;
	/** Output tokens, including reasoning. */
	output: number;
	/** Input tokens written to the cache. */
	cacheWrite: number;
	/** Input tokens read from the cache. */
	cacheRead: number;
}

/** One reply's token use, as read from a log line. */
export interface TokenEntry {
	/** When the reply was logged (Unix seconds). */
	at: number;
	model: string;
	counts: TokenCounts;
	/**
	 * Identifies the reply when the log writes it more than once (Claude Code
	 * writes one line per content block); entries with the same key count
	 * once. `null` when the log gives no id.
	 */
	key: string | null;
}

/** One model's sums for the two periods. */
export interface ModelTokens {
	model: string;
	today: TokenCounts;
	week: TokenCounts;
}

export const ZERO_TOKENS: Readonly<TokenCounts> = Object.freeze({
	input: 0,
	output: 0,
	cacheWrite: 0,
	cacheRead: 0,
});

/**
 * The number the token table shows: input, output and cache writes. Cache
 * reads are left out: they are context sent again at a lower price, and would
 * make up most of the total.
 */
export function countedTokens(counts: TokenCounts): number {
	return counts.input + counts.output + counts.cacheWrite;
}

function add(a: TokenCounts, b: TokenCounts): TokenCounts {
	return {
		input: a.input + b.input,
		output: a.output + b.output,
		cacheWrite: a.cacheWrite + b.cacheWrite,
		cacheRead: a.cacheRead + b.cacheRead,
	};
}

function max(a: TokenCounts, b: TokenCounts): TokenCounts {
	return {
		input: Math.max(a.input, b.input),
		output: Math.max(a.output, b.output),
		cacheWrite: Math.max(a.cacheWrite, b.cacheWrite),
		cacheRead: Math.max(a.cacheRead, b.cacheRead),
	};
}

/** Where "today" and "this week" start (Unix seconds). */
export interface Periods {
	dayStart: number;
	weekStart: number;
}

/**
 * Local midnight today and on this week's Monday, in the time zone of the
 * process. Built with calendar fields, so a daylight-saving change doesn't
 * shift either start by an hour.
 */
export function localPeriods(now: number): Periods {
	const day = new Date(now * 1000);
	day.setHours(0, 0, 0, 0);
	const week = new Date(day);
	// getDay(): 0 is Sunday. Days back to Monday: Mon 0, Tue 1, …, Sun 6.
	week.setDate(day.getDate() - ((day.getDay() + 6) % 7));
	week.setHours(0, 0, 0, 0);
	return { dayStart: day.getTime() / 1000, weekStart: week.getTime() / 1000 };
}

/**
 * Sums entries per model for today and this week. Entries before the week
 * starts or after `notAfter` are ignored; entries with the same key count
 * once, with the highest value of each count (a later copy of a reply can
 * only be more complete). Sorted by this week's {@link countedTokens}, highest
 * first, then by model name.
 */
export function tokensByModel(
	entries: Iterable<TokenEntry>,
	periods: Periods,
	notAfter: number,
): ModelTokens[] {
	const byKey = new Map<string, TokenEntry>();
	const unique: TokenEntry[] = [];
	for (const entry of entries) {
		if (entry.at < periods.weekStart || entry.at > notAfter) continue;
		if (entry.key === null) {
			unique.push(entry);
			continue;
		}
		const seen = byKey.get(entry.key);
		byKey.set(
			entry.key,
			seen === undefined
				? entry
				: { ...seen, counts: max(seen.counts, entry.counts) },
		);
	}
	unique.push(...byKey.values());

	const byModel = new Map<string, ModelTokens>();
	for (const entry of unique) {
		const sums = byModel.get(entry.model) ?? {
			model: entry.model,
			today: ZERO_TOKENS,
			week: ZERO_TOKENS,
		};
		sums.week = add(sums.week, entry.counts);
		if (entry.at >= periods.dayStart) {
			sums.today = add(sums.today, entry.counts);
		}
		byModel.set(entry.model, sums);
	}
	return [...byModel.values()].sort(
		(a, b) =>
			countedTokens(b.week) - countedTokens(a.week) ||
			(a.model < b.model ? -1 : a.model > b.model ? 1 : 0),
	);
}

/** A {@link FileSource} that can also read a growing log from where it left off. */
export interface LogSource extends FileSource {
	/** Size in bytes and modification time (ms) of a regular file. */
	stat(path: string): Promise<{ size: number; mtimeMs: number }>;
	/**
	 * The complete lines from byte `offset` on: the text up to and including
	 * the last line break, and the byte offset just after it. A line still
	 * being written is left for the next call. Rejects like `readText`.
	 */
	readLines(
		path: string,
		offset: number,
	): Promise<{ text: string; end: number }>;
}

/**
 * Turns new log text into entries. `state` belongs to one file and carries
 * what earlier lines said (e.g. Codex's current model) to later ones.
 */
export type TokenLogParser<S> = (text: string, state: S) => TokenEntry[];

interface CachedLog<S> {
	size: number;
	mtimeMs: number;
	/** Bytes already parsed. */
	offset: number;
	state: S;
	entries: TokenEntry[];
}

/**
 * Reads token entries from all `.jsonl` logs under some folders, keeping what
 * it has parsed between calls: an unchanged file is not read again, and a
 * grown one only from where the last call stopped. Logs are append-only; a
 * file that got smaller is read again from the start.
 */
export class TokenLogReader<S> {
	private readonly cache = new Map<string, CachedLog<S>>();
	private queue: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly files: LogSource,
		private readonly parse: TokenLogParser<S>,
		private readonly newState: () => S,
	) {}

	/**
	 * Entries logged at or after `since` (Unix seconds). A file last modified
	 * before `since` can't hold any and is skipped without being read.
	 * Calls run one at a time, so they never share a half-updated cache.
	 */
	read(dirs: readonly string[], since: number): Promise<TokenEntry[]> {
		const run = this.queue.then(() => this.readNow(dirs, since));
		this.queue = run.catch(() => undefined);
		return run;
	}

	private async readNow(
		dirs: readonly string[],
		since: number,
	): Promise<TokenEntry[]> {
		const listed = await Promise.all(
			dirs.map((dir) => this.files.listFiles(trimSlash(dir))),
		);
		const paths = new Set(listed.flat().filter((p) => p.endsWith(".jsonl")));
		for (const path of this.cache.keys()) {
			if (!paths.has(path)) this.cache.delete(path);
		}
		const result: TokenEntry[] = [];
		for (const path of [...paths].sort()) {
			const log = await this.update(path, since);
			if (log !== null) result.push(...log.entries);
		}
		return result;
	}

	private async update(
		path: string,
		since: number,
	): Promise<CachedLog<S> | null> {
		let log = this.cache.get(path);
		try {
			const { size, mtimeMs } = await this.files.stat(path);
			if (mtimeMs / 1000 < since) {
				this.cache.delete(path);
				return null;
			}
			if (log === undefined || size < log.offset) {
				log = {
					size: 0,
					mtimeMs: 0,
					offset: 0,
					state: this.newState(),
					entries: [],
				};
			}
			if (size !== log.size || mtimeMs !== log.mtimeMs) {
				const { text, end } = await this.files.readLines(path, log.offset);
				log.entries.push(...this.parse(text, log.state));
				log.offset = end;
				log.size = size;
				log.mtimeMs = mtimeMs;
			}
		} catch {
			// Removed or replaced since listing; the next call reads it again.
			this.cache.delete(path);
			return null;
		}
		log.entries = log.entries.filter((entry) => entry.at >= since);
		this.cache.set(path, log);
		return log;
	}
}

/**
 * Tokens by model for today and this week (local time) at time `now`.
 * Entries dated more than {@link CLOCK_SKEW_TOLERANCE_SECONDS} after `now`
 * are ignored, like quota readings.
 */
export async function readTokensByModel<S>(
	reader: TokenLogReader<S>,
	dirs: readonly string[],
	now: number,
): Promise<ModelTokens[]> {
	const periods = localPeriods(now);
	const entries = await reader.read(dirs, periods.weekStart);
	return tokensByModel(entries, periods, now + CLOCK_SKEW_TOLERANCE_SECONDS);
}
