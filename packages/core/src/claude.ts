/**
 * Claude Code quota, from the JSON Claude Code pipes to a status-line command.
 *
 * That JSON carries `rate_limits.five_hour` and `rate_limits.seven_day`, each
 * with `used_percentage` (0–100) and `resets_at` (Unix seconds); see
 * https://code.claude.com/docs/en/statusline. It is push-only, so the
 * status-line script (`packages/statusline`) saves those numbers to a snapshot
 * file and the monitor reads the file. Nothing else from the payload is kept:
 * it also holds paths, the session id and, behind a gateway, spend in dollars.
 *
 * Snapshot format (same as the R0.0 spike wrote, so either can read the other):
 * `{"captured_at": <s>, "rate_limits": {"five_hour": {"used_percentage": <n>,
 * "resets_at": <s> | null, "as_of": <s>}, "seven_day": {...}}}`, each window
 * optional, `as_of` too (when the numbers were current; the spike ignores it).
 */
import type { FileSource } from "./files.js";
import {
	isFiniteNumber,
	isObject,
	isTimestamp,
	type Json,
	trimSlash,
} from "./guards.js";
import {
	CLOCK_SKEW_TOLERANCE_SECONDS,
	type NormalizeOptions,
	type QuotaReading,
	type RawWindow,
	type ToolUsage,
	toToolUsage,
	type UnavailableReason,
	type WindowKind,
} from "./model.js";

/** The snapshot's file name inside the snapshot folder. */
export const CLAUDE_SNAPSHOT_FILE = "claude-rate-limits.json";

/** `~/.cache/ai-usage-monitor`, where the status-line script saves the snapshot. */
export function snapshotDirFrom(homeDir: string): string {
	return `${trimSlash(homeDir)}/.cache/ai-usage-monitor`;
}

/** Status-line keys, in the order they are written. */
const WINDOW_KEYS: readonly [string, WindowKind][] = [
	["five_hour", "fiveHour"],
	["seven_day", "weekly"],
];

/**
 * When a window's numbers were current: a time for every window of a
 * status-line payload (or `null`, unknown), or `"saved"` to read each
 * window's own `as_of` from a snapshot.
 */
type AsOfSource = number | null | "saved";

function rawWindow(raw: unknown, asOf: AsOfSource): RawWindow | null {
	if (!isObject(raw) || !isFiniteNumber(raw.used_percentage)) return null;
	const window: RawWindow = {
		usedPercent: raw.used_percentage,
		resetsAt: isTimestamp(raw.resets_at) ? raw.resets_at : null,
	};
	const time = asOf === "saved" ? raw.as_of : asOf;
	if (isTimestamp(time)) window.asOf = time;
	return window;
}

/** The 5-hour and 7-day windows of a `rate_limits` object; other keys are ignored. */
function windowsOf(
	rateLimits: Json,
	asOf: AsOfSource,
): Partial<Record<WindowKind, RawWindow>> {
	const windows: Partial<Record<WindowKind, RawWindow>> = {};
	for (const [key, kind] of WINDOW_KEYS) {
		const value = rawWindow(rateLimits[key], asOf);
		if (value !== null) windows[kind] = value;
	}
	return windows;
}

function hasWindow(windows: Partial<Record<WindowKind, RawWindow>>): boolean {
	return windows.fiveHour !== undefined || windows.weekly !== undefined;
}

/**
 * The quota in a status-line payload, captured at `capturedAt` (Unix seconds).
 * `null` when the payload has no usable window: `rate_limits` is absent before
 * the first reply of a session and on plans without these limits. `asOf`:
 * when the session last got a reply (its numbers come from that reply), if
 * known; it dates every window for {@link mergeClaudeReadings}.
 */
export function quotaFromStatusLine(
	payload: unknown,
	capturedAt: number,
	asOf: number | null = null,
): QuotaReading | null {
	if (!isObject(payload) || !isObject(payload.rate_limits)) return null;
	const windows = windowsOf(payload.rate_limits, asOf);
	// The status line doesn't report the plan.
	return hasWindow(windows) ? { capturedAt, plan: null, windows } : null;
}

/**
 * Of two readings of the same window (same reset time):
 * - both dated: the fresher one, since usage can drop within a window (a free
 *   reset on claude.ai, a plan change) while an idle session's replay is
 *   always older. The same date is the same reply replayed (e.g. at a mode
 *   change): the saved one stays unless usage is higher, so the capture time
 *   doesn't advance for nothing.
 * - only one dated: the dated one, whatever the usage. An undated reading
 *   can't be ordered: it may be an idle session's replay from before a reset
 *   (Codex review, PR #30). It also covers a snapshot saved before readings
 *   were dated.
 * - neither: the higher usage, since usage mostly only grows.
 */
function sameWindow(next: RawWindow, previous: RawWindow): Merged {
	const keep: Merged = { window: previous, fromNext: false };
	const take: Merged = { window: next, fromNext: true };
	if (next.asOf !== undefined && previous.asOf !== undefined) {
		if (next.asOf > previous.asOf) return take;
		if (next.asOf < previous.asOf) return keep;
		return next.usedPercent > previous.usedPercent ? take : keep;
	}
	if (next.asOf !== undefined) return take;
	if (previous.asOf !== undefined) return keep;
	return next.usedPercent >= previous.usedPercent ? take : keep;
}

/** A merged window, and whether its numbers came from the payload. */
interface Merged {
	window: RawWindow;
	fromNext: boolean;
}

/**
 * One window of the merged reading. `next` comes from the current payload,
 * `previous` from the saved snapshot. A window is identified by its reset
 * time.
 */
function mergeWindow(
	next: RawWindow | undefined,
	previous: RawWindow | undefined,
): Merged | undefined {
	const keep = (window: RawWindow): Merged => ({ window, fromNext: false });
	if (next === undefined) {
		// Missing from the payload: Claude Code dropped it after its reset
		// (then it shows as reset, 100% left), or this session's data is older
		// than the snapshot's. Either way the saved window is the better
		// answer, if it has a reset time.
		return previous?.resetsAt == null ? undefined : keep(previous);
	}
	const take: Merged = { window: next, fromNext: true };
	if (previous === undefined || previous.resetsAt === null) return take;
	if (next.resetsAt === null) return take;
	if (next.resetsAt > previous.resetsAt) return take; // a new window
	if (next.resetsAt < previous.resetsAt) return keep(previous); // an older window
	return sameWindow(next, previous);
}

/**
 * Merges a status-line payload's reading into the saved snapshot so older
 * numbers never replace newer ones. Each Claude Code session reports the
 * numbers from its own last reply, so an idle session's status line (rerun at
 * a reset time or a mode change) would otherwise overwrite newer numbers from
 * an active session. Per window: the later reset time wins; for the same
 * reset time, the fresher reading wins (else the higher usage, see
 * `sameWindow`); a window missing from the payload keeps the saved one if it
 * has a reset time.
 *
 * The capture time is `next`'s only if at least one merged window came from
 * it (undated equal usage counts: percentages arrive as whole numbers, so an
 * active session often repeats them; dated, a new reply has a later date).
 * Otherwise the payload added nothing, e.g. an idle session replaying older
 * numbers, and the saved capture time is kept so the data can still turn
 * stale.
 */
export function mergeClaudeReadings(
	next: QuotaReading,
	previous: QuotaReading | null,
): QuotaReading {
	if (previous === null) return next;
	const windows: Partial<Record<WindowKind, RawWindow>> = {};
	let fromNext = false;
	for (const [, kind] of WINDOW_KEYS) {
		const merged = mergeWindow(next.windows[kind], previous.windows[kind]);
		if (merged === undefined) continue;
		windows[kind] = merged.window;
		if (merged.fromNext) fromNext = true;
	}
	return {
		...next,
		capturedAt: fromNext ? next.capturedAt : previous.capturedAt,
		windows,
	};
}

/**
 * How far after now a window's date (`as_of`) may be and still order
 * readings. Small on purpose: a date ahead of the real clock (e.g. saved
 * before the clock was set back) would otherwise beat every genuinely newer
 * reply until the clock caught up (Codex review, PR #30).
 */
export const AS_OF_TOLERANCE_SECONDS = 5;

/**
 * `reading` with every window date more than {@link AS_OF_TOLERANCE_SECONDS}
 * after `now` removed: such a window is treated as undated, so a dated reply
 * wins over it.
 */
export function withoutFutureDates(
	reading: QuotaReading,
	now: number,
): QuotaReading {
	const windows: Partial<Record<WindowKind, RawWindow>> = {};
	for (const [, kind] of WINDOW_KEYS) {
		const window = reading.windows[kind];
		if (window === undefined) continue;
		if (
			window.asOf !== undefined &&
			window.asOf > now + AS_OF_TOLERANCE_SECONDS
		) {
			windows[kind] = {
				usedPercent: window.usedPercent,
				resetsAt: window.resetsAt,
			};
		} else {
			windows[kind] = window;
		}
	}
	return { ...reading, windows };
}

/** The snapshot file's content for a reading: numbers only. */
export function serializeClaudeSnapshot(reading: QuotaReading): string {
	const rateLimits: Record<
		string,
		{ used_percentage: number; resets_at: number | null; as_of?: number }
	> = {};
	for (const [key, kind] of WINDOW_KEYS) {
		const window = reading.windows[kind];
		if (window !== undefined) {
			rateLimits[key] = {
				used_percentage: window.usedPercent,
				resets_at: window.resetsAt,
				...(window.asOf === undefined ? {} : { as_of: window.asOf }),
			};
		}
	}
	return `${JSON.stringify({ captured_at: reading.capturedAt, rate_limits: rateLimits })}\n`;
}

/** Reads a snapshot file's content; `null` if it is not a usable snapshot. */
export function parseClaudeSnapshot(text: string): QuotaReading | null {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		return null;
	}
	// A time a Date can hold: anything else would show as NaN, and the UI
	// refuses it, which would hide the other tool's numbers too.
	if (!isObject(data) || !isTimestamp(data.captured_at)) return null;
	if (!isObject(data.rate_limits)) return null;
	const windows = windowsOf(data.rate_limits, "saved");
	return hasWindow(windows)
		? { capturedAt: data.captured_at, plan: null, windows }
		: null;
}

/**
 * The quota saved in `snapshotDir`. `no-source` when there is no snapshot
 * (status line not set up, or no reply on a plan with limits yet);
 * `no-quota-data` when it can't be used, including a snapshot dated more than
 * {@link CLOCK_SKEW_TOLERANCE_SECONDS} after `now`. The file is found through
 * `listFiles`, so a symbolic link in its place is not followed.
 */
export async function readClaudeQuota(
	files: FileSource,
	snapshotDir: string,
	now: number,
): Promise<QuotaReading | UnavailableReason> {
	const dir = trimSlash(snapshotDir);
	const path = `${dir}/${CLAUDE_SNAPSHOT_FILE}`;
	if (!(await files.listFiles(dir)).includes(path)) return "no-source";
	let text: string;
	try {
		text = await files.readText(path);
	} catch {
		// Replaced or removed between listing and reading.
		return "no-source";
	}
	const reading = parseClaudeSnapshot(text);
	if (reading === null) return "no-quota-data";
	if (reading.capturedAt > now + CLOCK_SKEW_TOLERANCE_SECONDS) {
		return "no-quota-data";
	}
	return reading;
}

/** Claude Code usage in the normalized model at time `now` (Unix seconds). */
export async function readClaudeUsage(
	files: FileSource,
	snapshotDir: string,
	now: number,
	options: NormalizeOptions = {},
): Promise<ToolUsage> {
	return toToolUsage(
		"claude",
		await readClaudeQuota(files, snapshotDir, now),
		now,
		options,
	);
}
