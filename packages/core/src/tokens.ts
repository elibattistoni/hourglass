/**
 * Tokens by model, today and this week, from the tools' session logs.
 *
 * Each log line that reports a reply's token use becomes a {@link TokenEntry};
 * {@link tokensByModel} sums them per model. Only model names, numbers and
 * timestamps are read: the logs also hold prompts and code, which are never
 * kept. No cost estimates.
 */
import { type LogSource, LogTail } from "./log-tail.js";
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

interface TokenLogState<S> {
	parser: S;
	entries: TokenEntry[];
}

/**
 * Reads token entries from all `.jsonl` logs under some folders, keeping what
 * it has parsed between calls (see {@link LogTail}).
 */
export class TokenLogReader<S> {
	private readonly tail: LogTail<TokenLogState<S>>;

	constructor(
		files: LogSource,
		private readonly parse: TokenLogParser<S>,
		newState: () => S,
	) {
		this.tail = new LogTail(files, () => ({ parser: newState(), entries: [] }));
	}

	/**
	 * Entries logged from an hour before `since` (Unix seconds; see
	 * {@link REPLY_SPAN_SECONDS}) up to `until`; entries outside are dropped
	 * as each stretch is parsed. A file last modified before that hour can't
	 * hold any and is skipped without being read. A file that disappears is
	 * skipped; any other read error rejects, so incomplete counts never look
	 * complete.
	 */
	read(
		dirs: readonly string[],
		since: number,
		until = Number.POSITIVE_INFINITY,
	): Promise<TokenEntry[]> {
		const from = since - REPLY_SPAN_SECONDS;
		const inRange = (entry: TokenEntry) =>
			entry.at >= from && entry.at <= until;
		return this.tail.update(
			dirs,
			{
				parse: (text, state) => {
					for (const entry of this.parse(text, state.parser)) {
						if (inRange(entry)) state.entries.push(entry);
					}
				},
				skip: ({ mtimeMs }) => mtimeMs / 1000 < from,
				// Only when the file changed: an unchanged file keeps (and returns)
				// all its entries, so a call with a narrower range doesn't lose
				// entries for good. tokensByModel filters by period anyway.
				beforeRead: (state) => {
					state.entries = state.entries.filter(inRange);
				},
			},
			({ states }) => {
				const result: TokenEntry[] = [];
				for (const state of states) {
					// A loop, not push(...entries): spreading a long list overflows the stack.
					for (const entry of state.entries) result.push(entry);
				}
				return result;
			},
		);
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
