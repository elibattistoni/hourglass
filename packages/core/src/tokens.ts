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
 * Sums entries per model for today and this week. Entries with the same key
 * are one reply logged more than once: they count once, at the earliest
 * copy's time, with the highest value of each count (a later copy can only
 * be more complete). Entries after `notAfter` are left out first, replies
 * before the week starts after merging. Sorted by this week's {@link countedTokens}, highest first,
 * then by model name.
 */
export function tokensByModel(
	entries: Iterable<TokenEntry>,
	periods: Periods,
	notAfter: number,
): ModelTokens[] {
	const byKey = new Map<string, TokenEntry>();
	const replies: TokenEntry[] = [];
	for (const entry of entries) {
		// Before merging, so a future-dated copy can't add its counts.
		if (entry.at > notAfter) continue;
		if (entry.key === null) {
			replies.push(entry);
			continue;
		}
		const seen = byKey.get(entry.key);
		byKey.set(
			entry.key,
			seen === undefined
				? entry
				: {
						...seen,
						at: Math.min(seen.at, entry.at),
						counts: max(seen.counts, entry.counts),
					},
		);
	}
	for (const reply of byKey.values()) replies.push(reply);

	const byModel = new Map<string, ModelTokens>();
	for (const reply of replies) {
		if (reply.at < periods.weekStart) continue;
		const sums = byModel.get(reply.model) ?? {
			model: reply.model,
			today: ZERO_TOKENS,
			week: ZERO_TOKENS,
		};
		sums.week = add(sums.week, reply.counts);
		if (reply.at >= periods.dayStart) {
			sums.today = add(sums.today, reply.counts);
		}
		byModel.set(reply.model, sums);
	}
	return [...byModel.values()].sort(
		(a, b) =>
			countedTokens(b.week) - countedTokens(a.week) ||
			(a.model < b.model ? -1 : a.model > b.model ? 1 : 0),
	);
}

/** Size, modification time and identity of a file. */
export interface LogStat {
	size: number;
	mtimeMs: number;
	/**
	 * Identifies the file itself, not its path (device and inode on Node):
	 * it changes when another file is moved to the same path.
	 */
	id: string;
}

/** A {@link FileSource} that can also read a growing log from where it left off. */
export interface LogSource extends FileSource {
	/** Size, modification time and identity of a regular file. */
	stat(path: string): Promise<LogStat>;
	/**
	 * Complete lines from byte `offset` on, reading at most about `maxBytes`:
	 * the text up to and including the last line break read, the byte offset
	 * just after it, and the file's size, modification time and identity as
	 * seen by this read (before reading). A
	 * line still being written is left for the next call; a single line longer
	 * than `maxBytes` is skipped (`text` empty, `end` after it). Rejects like
	 * `readText`.
	 */
	readLines(
		path: string,
		offset: number,
		maxBytes: number,
	): Promise<{ text: string; end: number } & LogStat>;
}

/** The most text one read turns into lines, so a huge log can't fill the memory at once. */
export const MAX_READ_BYTES = 8 * 1024 * 1024;

/**
 * How long the copies of one reply can be apart. Entries this much older than
 * the week are kept, so a reply whose first copy is just before Monday 00:00
 * still counts at that copy's time.
 */
const REPLY_SPAN_SECONDS = 60 * 60;

/**
 * Turns new log text into entries. `state` belongs to one file and carries
 * what earlier lines said (e.g. Codex's current model) to later ones.
 */
export type TokenLogParser<S> = (text: string, state: S) => TokenEntry[];

interface CachedLog<S> {
	size: number;
	mtimeMs: number;
	id: string;
	/** Bytes already parsed. */
	offset: number;
	state: S;
	entries: TokenEntry[];
}

/** The file is gone (deleted, or archived to another path since listing). */
function isMissing(error: unknown): boolean {
	const code = (error as { code?: unknown } | null)?.code;
	return code === "ENOENT" || code === "ENOTDIR";
}

/** Which entries a read keeps (Unix seconds, inclusive). */
interface Range {
	from: number;
	until: number;
}

/** Thrown when a file was replaced between `stat` and the read. */
class ReplacedError extends Error {}

/**
 * Reads token entries from all `.jsonl` logs under some folders, keeping what
 * it has parsed between calls: an unchanged file is not read again, and a
 * grown one only from where the last call stopped. Logs are append-only; a
 * file that got smaller or was replaced by another file is read again from
 * the start.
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
	 * Entries logged from an hour before `since` (Unix seconds; see
	 * {@link REPLY_SPAN_SECONDS}) up to `until`; entries outside are dropped
	 * as each stretch is parsed. A file last modified before that hour can't
	 * hold any and is skipped without being read. A file that disappears is
	 * skipped; any other read error rejects, so incomplete counts never look
	 * complete. Calls run one at a time, so they never share a half-updated
	 * cache.
	 */
	read(
		dirs: readonly string[],
		since: number,
		until = Number.POSITIVE_INFINITY,
	): Promise<TokenEntry[]> {
		const range = { from: since - REPLY_SPAN_SECONDS, until };
		const run = this.queue.then(() => this.readNow(dirs, range));
		this.queue = run.catch(() => undefined);
		return run;
	}

	private async readNow(
		dirs: readonly string[],
		range: Range,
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
			const log = await this.update(path, range);
			// A loop, not push(...entries): spreading a long list overflows the stack.
			if (log !== null) for (const entry of log.entries) result.push(entry);
		}
		return result;
	}

	/**
	 * Brings one file's cached entries up to date. A file replaced while it
	 * was read is read once more from the start; if that is replaced too, the
	 * read fails rather than leave the file out.
	 */
	private async update(
		path: string,
		range: Range,
	): Promise<CachedLog<S> | null> {
		try {
			try {
				return await this.updateOnce(path, range);
			} catch (error) {
				if (!(error instanceof ReplacedError)) throw error;
				this.cache.delete(path);
				return await this.updateOnce(path, range);
			}
		} catch (error) {
			this.cache.delete(path);
			// Gone (deleted, or archived since listing): the next call won't list it.
			if (isMissing(error)) return null;
			throw error;
		}
	}

	private async updateOnce(
		path: string,
		range: Range,
	): Promise<CachedLog<S> | null> {
		const { size, mtimeMs, id } = await this.files.stat(path);
		if (mtimeMs / 1000 < range.from) {
			this.cache.delete(path);
			return null;
		}
		let log = this.cache.get(path);
		const rewritten =
			log !== undefined && size === log.size && mtimeMs !== log.mtimeMs;
		if (log === undefined || id !== log.id || size < log.size || rewritten) {
			log = {
				size: 0,
				mtimeMs: 0,
				id,
				offset: 0,
				state: this.newState(),
				entries: [],
			};
		}
		if (size !== log.size || mtimeMs !== log.mtimeMs) {
			await this.readNewLines(path, log, range, size);
		}
		this.cache.set(path, log);
		return log;
	}

	/**
	 * Parses the file from `log.offset` to its last complete line, keeping
	 * only entries in `range`. Size and modification time are recorded as the
	 * last read saw them, so a write during the read shows up next time.
	 */
	private async readNewLines(
		path: string,
		log: CachedLog<S>,
		range: Range,
		expected: number,
	): Promise<void> {
		const inRange = (entry: TokenEntry) =>
			entry.at >= range.from && entry.at <= range.until;
		log.entries = log.entries.filter(inRange);
		for (;;) {
			const chunk = await this.files.readLines(
				path,
				log.offset,
				MAX_READ_BYTES,
			);
			// Another file, or this one cut shorter than what was already read
			// or than `stat` saw: start again from a fresh state.
			if (
				chunk.id !== log.id ||
				chunk.size < log.offset ||
				chunk.size < expected
			) {
				throw new ReplacedError(path);
			}
			for (const entry of this.parse(chunk.text, log.state)) {
				if (inRange(entry)) log.entries.push(entry);
			}
			log.size = chunk.size;
			log.mtimeMs = chunk.mtimeMs;
			if (chunk.end <= log.offset) return; // no complete line yet
			log.offset = chunk.end;
			if (log.offset >= chunk.size) return;
		}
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
	const notAfter = now + CLOCK_SKEW_TOLERANCE_SECONDS;
	const entries = await reader.read(dirs, periods.weekStart, notAfter);
	return tokensByModel(entries, periods, notAfter);
}
